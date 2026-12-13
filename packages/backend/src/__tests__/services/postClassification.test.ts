import { loadPostSafetyAssessments } from '../../db/posts/postSafetyRepository';
import {
  postSafetyClassification,
  postSafetyMaterial,
} from '../../services/moderation/contentClassification/safetyAssessment';
import * as evaluationRepository from '../../db/posts/postEvaluationRepository';
import {
  claimPostEvaluation,
  markPostEvaluationUncertain,
} from '../../db/posts/postEvaluationRepository';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClassificationTopicRef, PostType as PostTypeValue } from '@mention/shared-types';
import { eq } from 'drizzle-orm';
import * as oxyHelpers from '../../utils/oxyHelpers';
import type { DecisionRequest } from '@kaana.ai/contracts';
import {
  KaanaInvalidRequestError,
  KaanaRateLimitError,
  KaanaUnavailableError,
} from '@kaana.ai/sdk';
import { JEV_SHADOW_DAILY_LIMIT } from '../../services/moderation/contentClassification/jevLane';
import { metrics } from '../../utils/metrics';
import type * as jevShadow from '../../services/moderation/contentClassification/jevShadow';
import { postEvaluations } from '../../db/schema/postEvaluations';

/**
 * Coverage for the Stage-B AI post-classification batch service.
 *
 * The Oxy inference edge and the Topic registry are mocked — no network — but the
 * QUEUE is real. We drive `processQueue()` against rows in Postgres with canned
 * edge responses across every category the issue requires (positive, neutral,
 * mixed/constructive, toxic, spammy, low-quality) plus the failure/retry path,
 * and assert on the `postClassification` each post is left holding.
 *
 * Two invariants are checked throughout:
 *  - classification is independent of hashtags (none are read or written);
 *  - no provider/model string is ever written onto the post.
 *
 * ## What changed with the Postgres port, and why it is the whole point here
 *
 * The old suite mocked `Post.find` to return canned documents and then asserted
 * on the DOTTED `$set` objects handed to `bulkWrite`. Two of its checks were
 * assertions about a query object — `{ 'content.variants.0': { $exists: true } }`
 * for the batch selector and its negation for `markEmptyPosts` — written
 * explicitly because a filter keyed on the retired `content.text` would compile,
 * run, and match ZERO documents, stopping Stage-B network-wide in silence.
 *
 * That risk did not go away with the port; it got WORSE and changed shape. The
 * selector is now a correlated `EXISTS` subquery against `post_content_variants`
 * (`hasVariantSql`), and at drizzle 0.45.2 a column interpolated into a raw
 * `sql` template can render BARE in a single-table select — so the subquery
 * compares two of the INNER table's own columns, matches nothing, raises no
 * error, and the queue silently stops. An assertion on the built query cannot
 * tell that apart from a correct one. So every selector claim below is made by
 * seeding a row that must be picked and a row that must not, and asserting the
 * EXACT non-zero outcome on both.
 *
 * ## Owning the queue in a parallel run
 *
 * `classifyBatch` selects the oldest 25 unclassified published non-boost posts
 * IN THE WHOLE TABLE — it has no notion of a test scope, and vitest runs ten
 * files at once against one database. So each test seeds its subjects with an
 * ancient `createdAt` and pads the rest of the batch with its OWN filler posts,
 * and `expectBatchWasOurs` asserts that every entry the edge was handed belongs to
 * this suite. Without that guard a passing run could have been classifying
 * another file's rows out from under it.
 */

const { inferenceJSON, resolveTopicRefs, classificationEnabled } = vi.hoisted(() => ({
  classificationEnabled: { value: true },
  inferenceJSON: vi.fn(),
  resolveTopicRefs: vi.fn(),
}));

// Force classification ON for this suite (gated OFF by default). Everything
// else — the Postgres connection settings above all — comes from the REAL
// config: an object literal here would have to restate `config.postgres` and
// would then be the thing under test.
vi.mock('../../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config')>();
  return {
    ...actual,
    config: {
      ...actual.config,
      classification: {
        ...actual.config.classification,
        get enabled() {
          return classificationEnabled.value;
        },
      },
    },
  };
});

// The topic-observation reporter sends to Oxy off a timer; a test that classifies
// posts must not reach the network from it.
vi.mock('../../services/topics/TopicObservationReporter', () => ({
  topicObservationReporter: { recordPost: vi.fn(), recordIds: vi.fn() },
}));
vi.mock('../../utils/inference', () => ({
  inferenceJSON: (...args: unknown[]) => inferenceJSON(...args),
}));

// Mock ONLY the Topic registry resolution (an Oxy round trip). By default each
// slug resolves to a deterministic `topicId` so the canonical `topicRefs` carry
// registry linkage; individual tests override it to assert the fallbacks.
vi.mock('../../services/topics/TopicService', () => ({
  topicService: {
    resolveTopicRefs: (topics: Array<{ name: string; type?: 'topic' | 'entity' }>) =>
      resolveTopicRefs(topics),
  },
}));

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { postImports } from '../../db/schema/imports';
import { clearServiceScope, readPost, seedPost, serviceScope } from '../helpers/serviceFixtures';
import { insertPosts } from '../helpers/postFixtures';
import {
  deletePostRecord,
  updatePostAndContent,
  updatePostRecord,
} from '../../db/posts/postRepository';
import { PostType, PostVisibility } from '@mention/shared-types';
import {
  createProductionPostClassificationService,
  PostClassificationService,
  postClassificationService,
} from '../../services/moderation/PostClassificationService';
import { config } from '../../config';
import type {
  PostRecord,
  PostRecordClassification,
  PostRecordInput,
} from '../../db/posts/postRecord';

const scope = serviceScope('post-classification');
const AUTHOR = scope.user('author');

/**
 * `PostClassificationService.BATCH_SIZE`. Restated because it is private and
 * because owning the batch is what keeps this suite isolated — if it changes,
 * `expectBatchWasOurs` fails loudly rather than the suite quietly starting to
 * classify other files' posts.
 */
const BATCH_SIZE = 25;

/** Long before any other suite's rows, so ours sort to the head of the queue. */
const ANCIENT = Date.parse('2001-01-01T00:00:00.000Z');

/** Every body this suite writes starts with this, which is how ownership is proven. */
const OWNED_PREFIX = `${scope.name}:`;

interface AiResult {
  postIndex: number;
  topics: string[];
  sentiment: string;
  intent: string;
  scores: Record<string, number>;
  confidence: number;
  safety?: { classification: 'general' | 'mature' | 'unrated' };
}

/** A neutral, schema-valid inference result — what a filler post gets. */
function neutralResult(postIndex: number): AiResult {
  return {
    postIndex,
    topics: [],
    sentiment: 'neutral',
    intent: 'other',
    scores: {
      toxicity: 0,
      constructiveness: 0,
      spam: 0,
      quality: 0.5,
      controversy: 0,
      negativity: 0,
    },
    confidence: 0.5,
  };
}

let seedClock = 0;

/**
 * Seed one classifiable subject: published, public, non-boost, one rendition,
 * `classification_status` left at the column default of `pending`.
 *
 * Returned in seeding order, and each gets a `createdAt` one second after the
 * last, so subject N is at `postIndex` N in the inference payload.
 */
async function seedSubject(
  text: string,
  overrides: {
    hashtags?: string[];
    classification?: Partial<PostRecordClassification>;
    type?: PostTypeValue;
  } = {},
): Promise<PostRecord> {
  seedClock += 1;
  return seedPost(scope, {
    oxyUserId: AUTHOR,
    type: overrides.type ?? PostType.TEXT,
    hashtags: overrides.hashtags,
    content: { variants: [{ source: 'author', text: `${OWNED_PREFIX}${text}`, tag: 'en' }] },
    createdAt: new Date(ANCIENT + seedClock * 1000),
    ...(overrides.classification ? { postClassification: overrides.classification } : {}),
  });
}

/**
 * Pad the batch to {@link BATCH_SIZE} with this suite's own posts.
 *
 * Untracked on purpose: they carry the scope's owner prefix, so
 * `clearServiceScope`'s single sweep removes them without 24 individual deletes.
 */
async function padBatch(subjectCount: number): Promise<void> {
  const fillers = BATCH_SIZE - subjectCount;
  if (fillers <= 0) return;
  await insertPosts(
    Array.from(
      { length: fillers },
      (_unused, index): PostRecordInput => ({
        oxyUserId: AUTHOR,
        authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
        type: PostType.TEXT,
        visibility: PostVisibility.PUBLIC,
        status: 'published',
        content: {
          variants: [{ source: 'author', text: `${OWNED_PREFIX}filler ${index}`, tag: 'en' }],
        },
        // After every subject, before every other file's rows.
        createdAt: new Date(ANCIENT + (100 + index) * 1000),
      }),
    ),
  );
}

/** The batch the edge was handed, as the service serialized it. */
function inferencePayload(): Array<{
  postIndex: number;
  text: string;
  safetyMaterial: string | null;
}> {
  const [messages] = inferenceJSON.mock.calls[0] as [Array<{ role: string; content: string }>];
  const user = messages.find((message) => message.role === 'user');
  if (!user) throw new Error('no user message was sent to the inference edge');
  return JSON.parse(user.content);
}

/**
 * Assert the batch contained ONLY this suite's posts.
 *
 * The vacuity floor for every test below: the queue is global, so a batch that
 * silently picked up another file's rows would make the classification
 * assertions meaningless AND would corrupt that file mid-run.
 */
function expectBatchWasOurs(): void {
  const payload = inferencePayload();
  expect(payload).toHaveLength(BATCH_SIZE);
  for (const entry of payload) {
    expect(entry.text.startsWith(OWNED_PREFIX)).toBe(true);
  }
}

/**
 * Answer the inference edge with the canned results for the SUBJECTS and a neutral verdict for
 * every filler, so nothing in the batch is left to retry.
 */
function respondWith(subjectResults: AiResult[]): void {
  inferenceJSON.mockImplementation(async (messages: Array<{ role: string; content: string }>) => {
    const user = messages.find((message) => message.role === 'user');
    const payload = JSON.parse(user?.content ?? '[]') as Array<{ postIndex: number }>;
    const canned = new Map(subjectResults.map((result) => [result.postIndex, result]));
    return payload.map((entry) => canned.get(entry.postIndex) ?? neutralResult(entry.postIndex));
  });
}

/** The classification a post is left holding. */
async function classificationOf(postId: string): Promise<PostRecordClassification> {
  const post = await readPost(postId);
  if (!post) throw new Error(`post ${postId} is gone`);
  return post.postClassification;
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  vi.clearAllMocks();
  classificationEnabled.value = true;
  await clearServiceScope(scope);
  seedClock = 0;
  resolveTopicRefs.mockImplementation(
    async (
      topics: Array<{ name: string; type?: 'topic' | 'entity' }>,
    ): Promise<ClassificationTopicRef[]> =>
      topics.map((topic) => ({
        name: topic.name,
        topicId: `${topic.type ?? 'topic'}:${topic.name}`,
        ...(topic.type ? { type: topic.type } : {}),
      })),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await clearServiceScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('PostClassificationService — trusted safety assessments', () => {
  it('stores explicit revision-bound evidence and deletes it with the post', async () => {
    const post = await seedSubject('A sunny afternoon in the garden.');
    await padBatch(1);
    respondWith([{ ...neutralResult(0), safety: { classification: 'general' } }]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();
    expect(inferenceJSON.mock.calls[0][1]).toMatchObject({ maxTokens: 8000 });
    const assessment = (await loadPostSafetyAssessments([post.id, post.id])).get(post.id);
    expect(assessment).toMatchObject({
      materialDigest: postSafetyMaterial(post).digest,
      rating: 'general',
      assessmentVersion: 1,
    });
    expect(postSafetyClassification(post, assessment)).toBe('general');
    await deletePostRecord(post.id, undefined);
    expect((await loadPostSafetyAssessments([post.id])).size).toBe(0);
  });

  it('does not turn omitted verdicts or unassessed media into general', async () => {
    const missing = await seedSubject('An author may not provide their own safety verdict.', {
      classification: { sensitive: false },
    });
    const media = await seedSubject('A caption cannot assess the attached image.');
    await updatePostAndContent(
      media.id,
      {},
      { ...media.content, media: [{ id: 'unassessed-image', type: 'image' }] },
      [],
    );
    await padBatch(2);
    respondWith([neutralResult(0), { ...neutralResult(1), safety: { classification: 'general' } }]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();
    const assessments = await loadPostSafetyAssessments([missing.id, media.id]);
    expect(assessments.get(missing.id)?.rating).toBe('unrated');
    expect(assessments.get(media.id)?.rating).toBe('unrated');
    expect(inferencePayload()[1].safetyMaterial).toBeNull();
    // Ordinary ranking remains functional, independently of safety uncertainty.
    expect((await classificationOf(missing.id)).status).toBe('classified');
    expect((await classificationOf(media.id)).status).toBe('classified');
  });

  it('refuses an approval when the author edits while inference is in flight', async () => {
    const post = await seedSubject('The original material sent for assessment.');
    await padBatch(1);
    inferenceJSON.mockImplementation(async () => {
      await updatePostAndContent(
        post.id,
        { postClassification: { status: 'pending', attempts: 0 } },
        { variants: [{ source: 'author', text: 'Different material after assessment began.' }] },
        [],
      );
      return Array.from({ length: BATCH_SIZE }, (_, index) => ({
        ...neutralResult(index),
        safety: { classification: 'general' },
      }));
    });

    await postClassificationService.processQueue();
    expectBatchWasOurs();
    const current = await readPost(post.id);
    if (!current) throw new Error('post unexpectedly missing');
    const assessment = (await loadPostSafetyAssessments([post.id])).get(post.id);
    expect(assessment).toBeUndefined();
    expect(postSafetyClassification(current, assessment)).toBe('unrated');
    expect(current.postClassification.status).toBe('pending');
  });

  it('rejects ambiguous duplicate verdicts instead of choosing an approval', async () => {
    const post = await seedSubject('A result must identify each post exactly once.');
    await padBatch(1);
    inferenceJSON.mockResolvedValue([
      { ...neutralResult(0), safety: { classification: 'mature' } },
      { ...neutralResult(0), safety: { classification: 'general' } },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();
    expect((await loadPostSafetyAssessments([post.id])).size).toBe(0);
    expect((await classificationOf(post.id)).status).not.toBe('classified');
  });
});

describe('PostClassificationService — category classification', () => {
  it('classifies positive product feedback', async () => {
    const post = await seedSubject('I love how much faster the Mention feed feels now.');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['mention', 'product_feedback', 'feed'],
        sentiment: 'positive',
        intent: 'feedback',
        scores: {
          toxicity: 0,
          constructiveness: 0.8,
          spam: 0,
          quality: 0.75,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.9,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const classification = await classificationOf(post.id);
    expect(classification.status).toBe('classified');
    expect(classification.sentiment).toBe('positive');
    expect(classification.intent).toBe('feedback');
    expect(classification.topics).toEqual(['mention', 'product_feedback', 'feed']);
    expect(classification.classifiedAt).toBeInstanceOf(Date);
    expect(classification.confidence).toBe(0.9);
    expect(classification.scores.toxicity).toBe(0);
    expect(classification.scores.constructiveness).toBe(0.8);
  });

  it('classifies neutral posts', async () => {
    const post = await seedSubject('Heading to the office, see you all later.');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['personal_update'],
        sentiment: 'neutral',
        intent: 'personal_update',
        scores: {
          toxicity: 0,
          constructiveness: 0.2,
          spam: 0,
          quality: 0.4,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.7,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const classification = await classificationOf(post.id);
    expect(classification.sentiment).toBe('neutral');
    expect(classification.intent).toBe('personal_update');
    expect(classification.status).toBe('classified');
  });

  it('classifies constructive mixed criticism with high constructiveness and low toxicity', async () => {
    const post = await seedSubject(
      'The new feed still breaks when refreshing, but the direction is good.',
    );
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['mention', 'product_feedback', 'bugs', 'feed'],
        sentiment: 'mixed',
        intent: 'feedback',
        scores: {
          toxicity: 0,
          constructiveness: 0.85,
          spam: 0,
          quality: 0.8,
          controversy: 0.1,
          negativity: 0.45,
        },
        confidence: 0.88,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const { sentiment, scores } = await classificationOf(post.id);
    expect(sentiment).toBe('mixed');
    // Constructive criticism: negative but not toxic, and highly constructive.
    expect(scores.toxicity).toBe(0);
    expect(scores.constructiveness).toBe(0.85);
    expect(scores.negativity).toBe(0.45);
  });

  it('classifies toxic complaints with high toxicity and low constructiveness', async () => {
    const post = await seedSubject('This is trash and everyone here is stupid.');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['general_complaint'],
        sentiment: 'negative',
        intent: 'complaint',
        scores: {
          toxicity: 0.85,
          constructiveness: 0.05,
          spam: 0,
          quality: 0.15,
          controversy: 0.5,
          negativity: 0.95,
        },
        confidence: 0.9,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const { sentiment, scores } = await classificationOf(post.id);
    expect(sentiment).toBe('negative');
    expect(scores.toxicity).toBe(0.85);
    expect(scores.constructiveness).toBe(0.05);
  });

  it('classifies spammy posts with high spam score', async () => {
    const post = await seedSubject('FREE CRYPTO!!! Click here to claim 1000x returns now!!!');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['promotion'],
        sentiment: 'positive',
        intent: 'announcement',
        scores: {
          toxicity: 0.1,
          constructiveness: 0,
          spam: 0.95,
          quality: 0.05,
          controversy: 0.2,
          negativity: 0.1,
        },
        confidence: 0.92,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const { scores } = await classificationOf(post.id);
    expect(scores.spam).toBe(0.95);
    expect(scores.quality).toBe(0.05);
  });

  it('classifies low-quality posts with low quality score', async () => {
    const post = await seedSubject('k');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: [],
        sentiment: 'neutral',
        intent: 'other',
        scores: {
          toxicity: 0,
          constructiveness: 0,
          spam: 0,
          quality: 0.05,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.6,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const classification = await classificationOf(post.id);
    expect(classification.scores.quality).toBe(0.05);
    // An empty AI topic list must CLEAR the column rather than leave whatever the
    // Stage-A baseline put there — `topics` is the one field both stages own.
    expect(classification.topics ?? []).toEqual([]);
  });

  it('classifies a mixed batch of multiple posts by postIndex, not by arrival order', async () => {
    const first = await seedSubject('Great release today!');
    const second = await seedSubject('This app is garbage.');
    await padBatch(2);
    // Deliberately out of order in the response: the mapping is by `postIndex`.
    respondWith([
      {
        postIndex: 1,
        topics: ['complaint'],
        sentiment: 'negative',
        intent: 'complaint',
        scores: {
          toxicity: 0.4,
          constructiveness: 0.1,
          spam: 0,
          quality: 0.2,
          controversy: 0.3,
          negativity: 0.8,
        },
        confidence: 0.8,
      },
      {
        postIndex: 0,
        topics: ['announcement'],
        sentiment: 'positive',
        intent: 'announcement',
        scores: {
          toxicity: 0,
          constructiveness: 0.5,
          spam: 0,
          quality: 0.7,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.85,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    expect((await classificationOf(first.id)).sentiment).toBe('positive');
    expect((await classificationOf(second.id)).sentiment).toBe('negative');
  });
});

describe('PostClassificationService — provider/model isolation', () => {
  it('never writes a provider/model string onto the post', async () => {
    const post = await seedSubject('A normal post about coffee.');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['coffee'],
        sentiment: 'positive',
        intent: 'opinion',
        scores: {
          toxicity: 0,
          constructiveness: 0.3,
          spam: 0,
          quality: 0.5,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.8,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const serialized = JSON.stringify(await classificationOf(post.id)).toLowerCase();
    for (const banned of ['gemini', 'openai', 'anthropic', 'gpt', 'claude', 'model', 'provider']) {
      expect(serialized).not.toContain(banned);
    }
  });

  it('does not read or write hashtags (classification is independent of hashtags)', async () => {
    const post = await seedSubject('Loving the new design #mention #ui #ux', {
      hashtags: ['mention', 'ui', 'ux'],
    });
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['design', 'product_feedback'],
        sentiment: 'positive',
        intent: 'feedback',
        scores: {
          toxicity: 0,
          constructiveness: 0.6,
          spam: 0,
          quality: 0.7,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.85,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    // The author's hashtags are untouched by Stage B, and the AI's inferred
    // topics are what landed — not the tags. `hashtags` is its own column, so a
    // patch that reached it would be visible right here.
    const stored = await readPost(post.id);
    expect(stored?.hashtags).toEqual(['mention', 'ui', 'ux']);
    expect(stored?.postClassification.topics).toEqual(['design', 'product_feedback']);
    // Nor did Stage B touch the Stage-A normalization of those tags.
    expect(stored?.postClassification.hashtagsNorm).toBeUndefined();
  });
});

describe('PostClassificationService — Stage-A baseline preservation', () => {
  it('preserves the Stage-A deterministic fields through AI enrichment', async () => {
    // The AI stage patches only the fields it owns. Against the legacy store this was a
    // DOTTED `$set`; here it is a key-by-key merge in `updatePostRecord`. Either
    // way, writing the whole subdocument would wipe Stage A — and the only
    // assertion that can tell the difference is on the row afterwards.
    const post = await seedSubject('I love how much faster the Mention feed feels now.', {
      classification: {
        status: 'pending',
        languages: ['en', 'es'],
        region: 'ES',
        hashtagsNorm: ['feed'],
        version: 7,
        sensitive: true,
      },
    });
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['mention', 'feed', 'product_feedback'],
        sentiment: 'positive',
        intent: 'feedback',
        scores: {
          toxicity: 0,
          constructiveness: 0.8,
          spam: 0,
          quality: 0.75,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.9,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const classification = await classificationOf(post.id);
    // Stage A survived, field for field.
    expect(classification.languages).toEqual(['en', 'es']);
    expect(classification.region).toBe('ES');
    expect(classification.hashtagsNorm).toEqual(['feed']);
    expect(classification.version).toBe(7);
    expect(classification.sensitive).toBe(true);
    // Stage B was applied on top.
    expect(classification.status).toBe('classified');
    expect(classification.sentiment).toBe('positive');
    expect(classification.topics).toEqual(['mention', 'feed', 'product_feedback']);
  });
});

describe('PostClassificationService — canonical topicRefs resolution', () => {
  it('resolves AI-refined topics into registry-linked topicRefs, in order', async () => {
    const post = await seedSubject('A post about basketball and the lakers.');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['basketball', 'lakers'],
        sentiment: 'positive',
        intent: 'opinion',
        scores: {
          toxicity: 0,
          constructiveness: 0.4,
          spam: 0,
          quality: 0.6,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.8,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    // The registry resolver was called ONCE for the whole batch with the unique
    // slugs — the fillers contribute none.
    expect(resolveTopicRefs).toHaveBeenCalledTimes(1);
    expect(resolveTopicRefs.mock.calls[0][0]).toEqual([
      { name: 'sports' },
      { name: 'basketball' },
      { name: 'lakers' },
    ]);

    // Both encodings are persisted: `topics` is a scalar array column,
    // `topicRefs` a CHILD TABLE that `updatePostRecord` has to replace by hand.
    // That second write is the one worth pinning — the patch type accepts
    // `topicRefs` whether or not the implementation maps it, so a repository
    // that ignored the key would drop every registry-linked ref that Stage B
    // produces, silently, while `topics` kept looking right.
    const classification = await classificationOf(post.id);
    expect(classification.topics).toEqual(['sports', 'basketball', 'lakers']);
    expect(classification.topicRefs).toEqual([
      // Stored refs of equal relevance are read by name.
      { name: 'basketball', topicId: 'topic:basketball' },
      { name: 'lakers', topicId: 'topic:lakers' },
      { name: 'sports', topicId: 'topic:sports' },
    ]);
  });

  it('resolves named entities as entity topics, after the topics, and never twice', async () => {
    const post = await seedSubject('Zuckerberg showed the MacBook Pro in a talk about tech.');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['tech', 'lakers'],
        // The model double-spaces one name and repeats another as a topic.
        entities: ['Mark  Zuckerberg', 'MacBook Pro', 'lakers', 'mark zuckerberg'],
        sentiment: 'neutral',
        intent: 'news',
        scores: {
          toxicity: 0,
          constructiveness: 0.4,
          spam: 0,
          quality: 0.6,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.8,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    expect(resolveTopicRefs).toHaveBeenCalledTimes(1);
    expect(resolveTopicRefs.mock.calls[0][0]).toEqual([
      { name: 'tech' },
      { name: 'lakers' },
      { name: 'mark zuckerberg', type: 'entity' },
      { name: 'macbook pro', type: 'entity' },
    ]);
    const classification = await classificationOf(post.id);
    // `topics` stays the canonical generic list; entities live only in the refs.
    expect(classification.topics).toEqual(['tech', 'lakers']);
    // The table keeps no position, so the read-back order is the repository's
    // (relevance, then name); the test pins the SET.
    expect(classification.topicRefs).toEqual([
      { name: 'lakers', topicId: 'topic:lakers' },
      { name: 'macbook pro', topicId: 'entity:macbook pro', type: 'entity' },
      { name: 'mark zuckerberg', topicId: 'entity:mark zuckerberg', type: 'entity' },
      { name: 'tech', topicId: 'topic:tech' },
    ]);
  });

  it('falls back to name-only topicRefs when the registry resolves no id', async () => {
    const post = await seedSubject('A post about an obscure niche topic.');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['obscure_topic'],
        sentiment: 'neutral',
        intent: 'other',
        scores: {
          toxicity: 0,
          constructiveness: 0.2,
          spam: 0,
          quality: 0.3,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.5,
      },
    ]);
    // Registry returns the name without a topicId (unresolved slug).
    resolveTopicRefs.mockResolvedValueOnce([{ name: 'obscure_topic' }]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    expect(resolveTopicRefs).toHaveBeenCalledTimes(1);
    // The ref is stored by NAME with no `topic_id` — an unresolved slug is still
    // a canonical topic; readers that need a `topicId` simply skip it.
    const classification = await classificationOf(post.id);
    expect(classification.status).toBe('classified');
    expect(classification.topicRefs).toEqual([{ name: 'obscure_topic' }]);
  });

  it('stores name-only topicRefs when registry resolution throws (never drops the canonical list)', async () => {
    const post = await seedSubject('A post about coffee and espresso.');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['coffee', 'espresso'],
        sentiment: 'positive',
        intent: 'opinion',
        scores: {
          toxicity: 0,
          constructiveness: 0.3,
          spam: 0,
          quality: 0.5,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.7,
      },
    ]);
    resolveTopicRefs.mockRejectedValueOnce(new Error('registry unreachable'));

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    // The post is still classified and BOTH encodings survive — a registry
    // outage costs the `topicId` linkage, never the canonical topic list.
    const classification = await classificationOf(post.id);
    expect(classification.status).toBe('classified');
    expect(classification.topics).toEqual(['coffee', 'espresso']);
    expect(classification.topicRefs).toEqual([{ name: 'coffee' }, { name: 'espresso' }]);
  });

  it('CLEARS the existing topicRefs when enrichment returns no topics', async () => {
    // The replace is wholesale, not a merge: a topic the classifier dropped has
    // to disappear. Seeded WITH refs so "none afterwards" is a clearance rather
    // than a post that never had any — the difference the previous case cannot
    // make on its own.
    const post = await seedSubject('used to be about chess', {
      classification: {
        status: 'pending',
        topicRefs: [{ name: 'chess', topicId: 'topic:chess' }],
      },
    });
    expect((await classificationOf(post.id)).topicRefs).toEqual([
      { name: 'chess', topicId: 'topic:chess' },
    ]);
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: [],
        sentiment: 'neutral',
        intent: 'other',
        scores: {
          toxicity: 0,
          constructiveness: 0,
          spam: 0,
          quality: 0.3,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.4,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    // An empty list clears the rows; the reload reports `undefined`, not `[]`.
    expect((await classificationOf(post.id)).topicRefs).toBeUndefined();
    expect((await classificationOf(post.id)).status).toBe('classified');
  });

  it('REPLACES rather than appends, so a dropped topic is gone', async () => {
    const post = await seedSubject('a post whose topics change', {
      classification: {
        status: 'pending',
        topicRefs: [
          { name: 'chess', topicId: 'topic:chess' },
          { name: 'sailing', topicId: 'topic:sailing' },
        ],
      },
    });
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['sailing'],
        sentiment: 'neutral',
        intent: 'other',
        scores: {
          toxicity: 0,
          constructiveness: 0,
          spam: 0,
          quality: 0.4,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.6,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    // `chess` is gone, not merged. The `(post_id, name)` unique index would have
    // rejected a plain re-insert of `sailing`, so an append-only implementation
    // fails loudly here rather than silently doubling.
    expect((await classificationOf(post.id)).topicRefs).toEqual([
      { name: 'sailing', topicId: 'topic:sailing' },
    ]);
  });

  it('stores no topicRefs row when the AI returns no topics', async () => {
    const post = await seedSubject('gm everyone');
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: [],
        sentiment: 'neutral',
        intent: 'personal_update',
        scores: {
          toxicity: 0,
          constructiveness: 0.1,
          spam: 0,
          quality: 0.2,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.4,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    // No topics anywhere in the batch → the resolver is never called at all.
    expect(resolveTopicRefs).not.toHaveBeenCalled();
    expect((await classificationOf(post.id)).topicRefs).toBeUndefined();
  });
});

/**
 * The two `topicRefs` properties the enrichment path depends on but cannot
 * itself demonstrate.
 *
 * `classifyBatch` always sends `status`, `attempts` and `classifiedAt` alongside
 * the refs, so it can never produce a patch whose scalar set is EMPTY — and the
 * AI never supplies a `relevance`, so it can never produce two refs that sort
 * differently from alphabetical. Both are reachable from a direct
 * `updatePostRecord` / seed, and both are load-bearing for this suite: the first
 * is what makes the child write survive the "nothing to update" early return,
 * the second is the read order every assertion above is written against.
 */
describe('PostClassificationService — the topicRefs write and read order it relies on', () => {
  it('writes topicRefs from a patch that carries NO scalar values', async () => {
    // `updatePostRecord` returns early when the scalar set is empty. The child
    // write has to happen BEFORE that return, or a patch carrying only
    // `topicRefs` silently does nothing.
    const post = await seedSubject('a post whose scalars are already correct');

    await updatePostRecord(post.id, {
      postClassification: { topicRefs: [{ name: 'kayaking', topicId: 'topic:kayaking' }] },
    });

    expect((await classificationOf(post.id)).topicRefs).toEqual([
      { name: 'kayaking', topicId: 'topic:kayaking' },
    ]);
  });

  it('leaves existing topicRefs untouched when the patch omits them', async () => {
    // A status-only update must not wipe the classifier's work — `undefined`
    // means "not stated", which is a different thing from `[]`.
    const post = await seedSubject('a post with settled topics', {
      classification: {
        status: 'classified',
        topicRefs: [{ name: 'kayaking', topicId: 'topic:kayaking' }],
      },
    });

    await updatePostRecord(post.id, { postClassification: { attempts: 2 } });

    const classification = await classificationOf(post.id);
    expect(classification.attempts).toBe(2);
    expect(classification.topicRefs).toEqual([{ name: 'kayaking', topicId: 'topic:kayaking' }]);
  });

  it('reads topicRefs back by RELEVANCE, with the name only as a tie-break', async () => {
    // The table has no `position` column, so insertion order is unrecoverable
    // and the read-back sorts `relevance DESC NULLS LAST, name ASC`. Chosen so
    // the two candidate sorts DISAGREE: alphabetically this is
    // `alpha, mid, zulu`, and by relevance it is `zulu, mid, alpha`. Every
    // assertion elsewhere in this file happens to use relevance-free refs whose
    // alphabetical order is also the stored one, so without this case the sort
    // could be either and nothing would notice.
    const post = await seedSubject('a post the classifier ranked', {
      classification: {
        status: 'classified',
        topicRefs: [
          { name: 'alpha', topicId: 'topic:alpha', relevance: 2 },
          { name: 'zulu', topicId: 'topic:zulu', relevance: 9 },
          { name: 'mid', topicId: 'topic:mid', relevance: 5 },
        ],
      },
    });

    expect((await classificationOf(post.id)).topicRefs?.map((ref) => ref.name)).toEqual([
      'zulu',
      'mid',
      'alpha',
    ]);
  });

  it('sorts a ref with NO relevance last, whatever its name', async () => {
    // `NULLS LAST` is the half a plain `relevance DESC` gets wrong: postgres
    // sorts NULLs FIRST on a descending sort by default, which would put the
    // unranked topic at the head of the list.
    const post = await seedSubject('a post with one ranked and one unranked topic', {
      classification: {
        status: 'classified',
        topicRefs: [
          // Alphabetically first AND unranked, so it leads under either mistake.
          { name: 'aaa-unranked', topicId: 'topic:aaa' },
          { name: 'zzz-ranked', topicId: 'topic:zzz', relevance: 4 },
        ],
      },
    });

    expect((await classificationOf(post.id)).topicRefs?.map((ref) => ref.name)).toEqual([
      'zzz-ranked',
      'aaa-unranked',
    ]);
  });

  it('refuses a relevance outside the 1..10 scale rather than truncating it', async () => {
    // `relevance` is a 1..10 integer, NOT a percentage — a caller handing it a
    // 0..100 confidence must fail loudly at the CHECK instead of storing a
    // number every reader would misinterpret.
    //
    // The CHECK name is asserted off `cause`, not off the message: drizzle wraps
    // the driver error in a `Failed query: …` string that names the table but
    // not the constraint, so matching the message would pass for a NOT NULL or a
    // foreign-key violation just as happily.
    const rejection = await seedSubject('a post scored on the wrong scale', {
      classification: {
        status: 'classified',
        topicRefs: [{ name: 'overscored', topicId: 'topic:overscored', relevance: 90 }],
      },
    }).then(
      () => null,
      (error: { cause?: { constraint_name?: string } }) => error,
    );

    expect(rejection).not.toBeNull();
    expect(rejection?.cause?.constraint_name).toBe(
      'post_classification_topic_refs_relevance_check',
    );
  });
});

describe('PostClassificationService — failure and retry behavior', () => {
  it('leaves posts pending (retry) on AI network failure under the retry budget', async () => {
    const post = await seedSubject('A post that will fail to classify.');
    await padBatch(1);
    inferenceJSON.mockRejectedValue(new Error('network down'));

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const classification = await classificationOf(post.id);
    expect(classification.status).toBe('pending');
    expect(classification.attempts).toBe(1);
    // Still retryable, so nothing may claim it was decided.
    expect(classification.classifiedAt).toBeUndefined();
  });

  it('flips to failed once the retry budget is exhausted', async () => {
    // attempts already at 2 → next attempt (3) hits MAX_ATTEMPTS and expires.
    const post = await seedSubject('A persistently failing post.', {
      classification: { status: 'pending', attempts: 2 },
    });
    await padBatch(1);
    inferenceJSON.mockRejectedValue(new Error('still down'));

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const classification = await classificationOf(post.id);
    expect(classification.status).toBe('failed');
    expect(classification.attempts).toBe(3);
    expect(classification.classifiedAt).toBeInstanceOf(Date);
  });

  it('marks posts for retry when the AI response fails schema validation', async () => {
    const post = await seedSubject('Schema-busting response incoming.');
    await padBatch(1);
    // Score out of range → zod validation fails → the WHOLE batch is retried.
    inferenceJSON.mockResolvedValue([
      {
        postIndex: 0,
        topics: ['x'],
        sentiment: 'positive',
        intent: 'opinion',
        scores: {
          toxicity: 5,
          constructiveness: 0,
          spam: 0,
          quality: 0,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.5,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const classification = await classificationOf(post.id);
    expect(classification.status).toBe('pending');
    expect(classification.attempts).toBe(1);
  });

  it('counts an attempt for a post missing from the AI response', async () => {
    const present = await seedSubject('This one got classified.');
    const missing = await seedSubject('This one was dropped by the model.');
    await padBatch(2);
    // A result for index 0 and every filler, but nothing for index 1.
    respondWith([
      {
        postIndex: 0,
        topics: ['ok'],
        sentiment: 'neutral',
        intent: 'other',
        scores: {
          toxicity: 0,
          constructiveness: 0,
          spam: 0,
          quality: 0.5,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.7,
      },
    ]);
    inferenceJSON.mockImplementation(async (messages: Array<{ role: string; content: string }>) => {
      const user = messages.find((message) => message.role === 'user');
      const payload = JSON.parse(user?.content ?? '[]') as Array<{ postIndex: number }>;
      return payload
        .filter((entry) => entry.postIndex !== 1)
        .map((entry) =>
          entry.postIndex === 0
            ? {
                postIndex: 0,
                topics: ['ok'],
                sentiment: 'neutral',
                intent: 'other',
                scores: {
                  toxicity: 0,
                  constructiveness: 0,
                  spam: 0,
                  quality: 0.5,
                  controversy: 0,
                  negativity: 0,
                },
                confidence: 0.7,
              }
            : neutralResult(entry.postIndex),
        );
    });

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    expect((await classificationOf(present.id)).status).toBe('classified');
    const dropped = await classificationOf(missing.id);
    expect(dropped.status).toBe('pending');
    expect(dropped.attempts).toBe(1);
  });

  it('preserves the queue when the product classification switch is off', async () => {
    const post = await seedSubject('Should not be processed when inference is off.');
    await padBatch(1);
    classificationEnabled.value = false;

    await postClassificationService.processQueue();

    expect(inferenceJSON).not.toHaveBeenCalled();
    const classification = await classificationOf(post.id);
    expect(classification.status).toBe('pending');
    expect(classification.attempts).toBe(0);
  });
});

/**
 * THE BATCH SELECTOR — the silent failure this suite exists to prevent.
 *
 * The body lives in `post_content_variants`, so the selector is a correlated
 * `EXISTS` subquery. Nothing about that is type-checked at the value level: a
 * subquery whose correlation is lost matches every row or none, runs without
 * error, and Stage-B classification simply stops network-wide — no exception,
 * no failing request, nothing to page anyone. "Selected nothing" and "nothing to
 * select" are indistinguishable unless the test seeds something that MUST be
 * selected next to something that MUST NOT.
 */
describe('PostClassificationService — the batch selector reads the body’s REAL home', () => {
  it('selects a post that HAS a rendition and skips one that does not', async () => {
    const withBody = await seedSubject('A perfectly ordinary sentence to classify.');
    // No rendition at all: a boost is exactly this shape.
    seedClock += 1;
    const withoutBody = await seedPost(scope, {
      oxyUserId: AUTHOR,
      content: {},
      createdAt: new Date(ANCIENT + seedClock * 1000),
    });
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['general'],
        sentiment: 'neutral',
        intent: 'personal_update',
        scores: {
          toxicity: 0,
          constructiveness: 0.2,
          spam: 0,
          quality: 0.4,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.7,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    // The body-carrying post was classified BY THE AI…
    const classified = await classificationOf(withBody.id);
    expect(classified.status).toBe('classified');
    expect(classified.sentiment).toBe('neutral');
    expect(classified.topics).toEqual(['general']);
    // …and the body-less one never reached inference: `markEmptyPosts` retired it
    // with the neutral column defaults, so it is `classified` with NO sentiment
    // the model chose and no topics. The two are distinguishable, which is the
    // whole point.
    const retired = await classificationOf(withoutBody.id);
    expect(retired.status).toBe('classified');
    expect(retired.topics).toBeUndefined();
    expect(retired.confidence).toBe(0);
    expect(inferencePayload().some((entry) => entry.text.includes('ordinary sentence'))).toBe(true);
  });

  it('ranks the primary rendition while safety assesses every visible rendition', async () => {
    // Classifying a machine translation would feed the classifier our own output;
    // a second author language would say the same thing twice.
    seedClock += 1;
    const post = await seedPost(scope, {
      oxyUserId: AUTHOR,
      content: {
        variants: [
          {
            source: 'author',
            tag: 'es',
            text: `${OWNED_PREFIX}el cuerpo primario que hay que clasificar`,
          },
          {
            source: 'machine',
            tag: 'en',
            text: `${OWNED_PREFIX}the machine translation that must NOT be classified`,
          },
        ],
      },
      createdAt: new Date(ANCIENT + seedClock * 1000),
    });
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['general'],
        sentiment: 'neutral',
        intent: 'personal_update',
        scores: {
          toxicity: 0,
          constructiveness: 0.2,
          spam: 0,
          quality: 0.4,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.7,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    const sent = JSON.stringify(inferencePayload().map((entry) => entry.text));
    expect(inferencePayload()[0].safetyMaterial).toContain('must NOT be classified');
    expect(sent).toContain('el cuerpo primario que hay que clasificar');
    expect(sent).not.toContain('must NOT be classified');
    expect((await classificationOf(post.id)).status).toBe('classified');
  });

  it('never queues a BOOST, even though a boost can carry a rendition', async () => {
    // A boost has nothing of its own to classify. `repost_of IS NULL` is the
    // discriminator, and `<> NULL` — the literal translation of the legacy store's
    // `$ne: null` — is NULL for every row, which would empty the queue entirely.
    const original = await seedSubject('the original everyone is boosting');
    seedClock += 1;
    const repost = await seedPost(scope, {
      oxyUserId: scope.user('booster'),
      type: PostType.REPOST,
      boostOf: original.id,
      content: { variants: [{ source: 'author', text: `${OWNED_PREFIX}boost body`, tag: 'en' }] },
      createdAt: new Date(ANCIENT + seedClock * 1000),
    });
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['general'],
        sentiment: 'neutral',
        intent: 'personal_update',
        scores: {
          toxicity: 0,
          constructiveness: 0.2,
          spam: 0,
          quality: 0.4,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.7,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    // Listed rather than `.some(...) === false`, so a failure prints the body
    // that reached the classifier instead of `expected true to be false`.
    expect(
      inferencePayload()
        .map((entry) => entry.text)
        .filter((text) => text.includes('boost body')),
    ).toEqual([]);
    // The original WAS classified — proving the queue ran at all, so "the boost
    // was skipped" cannot be satisfied by an empty batch.
    expect((await classificationOf(original.id)).status).toBe('classified');
    expect((await classificationOf(repost.id)).status).toBe('pending');
  });

  it('never queues an unpublished post', async () => {
    const published = await seedSubject('a published post');
    seedClock += 1;
    const draft = await seedPost(scope, {
      oxyUserId: AUTHOR,
      status: 'draft',
      content: { variants: [{ source: 'author', text: `${OWNED_PREFIX}a draft body`, tag: 'en' }] },
      createdAt: new Date(ANCIENT + seedClock * 1000),
    });
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['general'],
        sentiment: 'neutral',
        intent: 'personal_update',
        scores: {
          toxicity: 0,
          constructiveness: 0.2,
          spam: 0,
          quality: 0.4,
          controversy: 0,
          negativity: 0,
        },
        confidence: 0.7,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    expect(
      inferencePayload()
        .map((entry) => entry.text)
        .filter((text) => text.includes('a draft body')),
    ).toEqual([]);
    expect((await classificationOf(published.id)).status).toBe('classified');
    expect((await classificationOf(draft.id)).status).toBe('pending');
  });

  it('never re-queues a post that is already classified', async () => {
    const done = await seedSubject('already handled', {
      classification: { status: 'classified', sentiment: 'positive', topics: ['kept'] },
    });
    const pending = await seedSubject('still waiting');
    // One subject, not two: the classified one is not queueable, so padding for
    // two would leave the batch one short of `BATCH_SIZE` and another file's row
    // could take the slot.
    await padBatch(1);
    respondWith([
      {
        postIndex: 0,
        topics: ['fresh'],
        sentiment: 'negative',
        intent: 'complaint',
        scores: {
          toxicity: 0,
          constructiveness: 0,
          spam: 0,
          quality: 0.3,
          controversy: 0,
          negativity: 0.6,
        },
        confidence: 0.6,
      },
    ]);

    await postClassificationService.processQueue();
    expectBatchWasOurs();

    // The already-classified post keeps its verdict untouched…
    const untouched = await classificationOf(done.id);
    expect(untouched.sentiment).toBe('positive');
    expect(untouched.topics).toEqual(['kept']);
    // …and the pending one took index 0, which is what proves the queue skipped
    // it rather than simply not running.
    expect((await classificationOf(pending.id)).topics).toEqual(['fresh']);
  });
});

describe('PostClassificationService — imported posts never displace live work', () => {
  /**
   * Seed a post IMPORTED from another platform: an ordinary row with its
   * original, much older `created_at`, plus the ledger row that marks it.
   * `ageSeconds` is how far BEFORE every live subject it sits, which is the
   * whole hazard — oldest-first would put it at the head of the queue.
   */
  async function seedImported(text: string, ageSeconds: number): Promise<PostRecord> {
    const post = await seedPost(scope, {
      oxyUserId: AUTHOR,
      type: PostType.TEXT,
      content: { variants: [{ source: 'author', text: `${OWNED_PREFIX}${text}`, tag: 'en' }] },
      createdAt: new Date(ANCIENT - ageSeconds * 1000),
    });
    await getDb()
      .insert(postImports)
      .values({
        postId: post.id,
        oxyUserId: AUTHOR,
        platform: 'mastodon',
        sourceId: `${scope.name}-${post.id}`,
        sourceUrl: `https://mastodon.example/@author/${post.id}`,
        importBatchId: `${scope.name}-batch`,
      });
    return post;
  }

  it('leaves an OLDER imported post pending while live posts fill the batch', async () => {
    const imported = await seedImported('an old imported post', 10_000);
    const live = await seedSubject('written on Mention today');
    await padBatch(1);
    respondWith([]);

    await postClassificationService.processQueue();

    // A full live batch, and the imported post — older than all of it — is not in it.
    expectBatchWasOurs();
    expect(inferencePayload().some((entry) => entry.text.includes('an old imported post'))).toBe(
      false,
    );
    expect((await classificationOf(imported.id)).status).toBe('pending');
    expect((await classificationOf(live.id)).status).toBe('classified');
  });

  it('classifies imported posts, in a small batch, once the live queue is empty', async () => {
    const imported = await Promise.all(
      Array.from({ length: 12 }, (_unused, index) =>
        seedImported(`imported ${index}`, 1_000 + index),
      ),
    );
    respondWith([]);

    await postClassificationService.processQueue();

    // Bounded: ten of the twelve, oldest first — never a full live-sized batch.
    const payload = inferencePayload();
    expect(payload).toHaveLength(10);
    for (const entry of payload)
      expect(entry.text.startsWith(`${OWNED_PREFIX}imported `)).toBe(true);
    const statuses = await Promise.all(imported.map((post) => classificationOf(post.id)));
    expect(
      statuses.filter((classification) => classification.status === 'classified'),
    ).toHaveLength(10);
    // The two YOUNGEST (index 0 and 1 are the least old) wait for the next idle cycle.
    expect(statuses[0].status).toBe('pending');
    expect(statuses[1].status).toBe('pending');
  });
});

describe('PostClassificationService — Jev shadow lane', () => {
  const release: jevShadow.ShadowRelease = {
    evaluationVersion: 'shadow-v1',
    supportedLanguages: ['en'],
  };
  const answering = 'synthetic/jev@observed-fixture';
  const signals: jevShadow.ShadowSignals = {
    resolvedModel: answering,
    topics: [],
    languages: ['en'],
    languageEvidence: [{ language: 'en', probability: 0.9 }],
    sdkReceipt: {
      requestId: 'synthetic-request',
      routingPolicy: { routingPolicyId: 'fixture-policy', policyVersion: 1 },
    },
    spam: 0,
    repetition: 0,
    feedValue: 0.5,
  };

  /** The lane's candidate list is global; each test hands it only its own posts. */
  function candidates(...ids: string[]) {
    vi.spyOn(evaluationRepository, 'listShadowCandidates').mockResolvedValue(ids);
  }
  function ledgerOf(postId: string) {
    return getDb().select().from(postEvaluations).where(eq(postEvaluations.postId, postId));
  }
  async function englishSubject(text: string) {
    return seedSubject(text, { classification: { languages: ['en'] } });
  }

  it('runs the production lane with the canonical classifier off and records the answering model', async () => {
    classificationEnabled.value = false;
    const token = vi.fn(async (_target: string | URL) => 'synthetic-only');
    vi.spyOn(oxyHelpers, 'getServiceOxyClient').mockReturnValue({
      createServiceClient: () => ({
        fetch: (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const headers = new Headers(init?.headers);
          headers.set('authorization', 'Bearer synthetic-only');
          return fetch(input, { ...init, headers });
        },
        getAccessToken: token,
        dispose() {},
      }),
    } as unknown as ReturnType<typeof oxyHelpers.getServiceOxyClient>);
    const post = await englishSubject('Native eligible content');
    candidates(post.id);
    const transport = vi.fn(async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as DecisionRequest;
      expect(request).not.toHaveProperty('model');
      return Response.json(
        {
          schemaVersion: 1,
          requestId: 'kaana-request',
          model: answering,
          routingPolicy: { routingPolicyId: 'decisions-profile', policyVersion: 3 },
          usage: [{ unit: 'input_tokens', quantity: 17 }],
          data: request.questions.map((q) =>
            q.kind === 'score'
              ? {
                  id: q.id,
                  kind: 'score',
                  reply: 3,
                  mean: 3,
                  confidence: 0.5,
                  distribution: [0, 0, 0, 1, 0],
                }
              : { id: q.id, kind: 'noul', probability: 0.1 },
          ),
        },
        { headers: { 'Kaana-Request-Id': 'kaana-request' } },
      );
    });
    vi.stubGlobal('fetch', transport);
    const counter = vi.spyOn(metrics, 'incrementCounter');

    await createProductionPostClassificationService().processQueue();

    expect(transport).toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(await ledgerOf(post.id)).toEqual([
      expect.objectContaining({
        state: 'completed',
        resolvedModel: answering,
        policyRef: 'decisions-profile',
        policyVersion: 3,
      }),
    ]);
    expect(counter).toHaveBeenCalledWith('post_evaluation_total', 1, {
      outcome: 'completed',
      model: answering,
    });
    expect(inferenceJSON).not.toHaveBeenCalled();
    expect((await classificationOf(post.id)).status).toBe('pending');
  });

  it('releases a claim Kaana refused before it ran, and sleeps until the next UTC day once the allowance is spent', async () => {
    const post = await englishSubject('Refused before it ran');
    candidates(post.id);
    respondWith([]);
    await padBatch(1);
    const evaluate = vi.fn(async () => {
      throw new KaanaRateLimitError({
        code: 'rate_limited',
        message: 'Daily cap reached.',
        status: 429,
        requestId: 'kaana-request',
        retryable: true,
      });
    });
    const worker = new PostClassificationService({ release, evaluate });
    await worker.processQueue();
    expect(await ledgerOf(post.id)).toEqual([]);
    await worker.processQueue();
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a provider error', 'provider_error', 502],
    ['a gateway page in front of Kaana', 'service_unavailable', 502],
  ] as const)(
    'quarantines a call that may have run (%s) and never sends it again',
    async (_name, code, status) => {
      const post = await englishSubject(`May have run: ${code}`);
      candidates(post.id);
      respondWith([]);
      await padBatch(1);
      const evaluate = vi.fn(async () => {
        throw new KaanaUnavailableError({
          code,
          message: 'Upstream failed.',
          status,
          requestId: 'kaana-request',
          retryable: true,
        });
      });
      const worker = new PostClassificationService({ release, evaluate });
      await worker.processQueue();
      await worker.processQueue();
      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(await ledgerOf(post.id)).toEqual([
        expect.objectContaining({ state: 'cost_uncertain' }),
      ]);
      expect((await classificationOf(post.id)).attempts).toBe(0);
    },
  );

  it('keeps a request Kaana refused on its own merits, never resends it, and moves on to the next post', async () => {
    const refused = await englishSubject('Refused on its own merits');
    const next = await englishSubject('The next candidate');
    candidates(refused.id, next.id);
    respondWith([]);
    await padBatch(1);
    const evaluate = vi
      .fn()
      .mockRejectedValueOnce(
        new KaanaInvalidRequestError({
          code: 'invalid_request',
          message: 'The request cannot be served as asked.',
          status: 400,
          requestId: 'kaana-request',
          retryable: false,
        }),
      )
      .mockResolvedValueOnce(signals);
    const worker = new PostClassificationService({ release, evaluate });
    await worker.processQueue();
    expect(await ledgerOf(refused.id)).toEqual([expect.objectContaining({ state: 'rejected' })]);
    expect(await ledgerOf(next.id)).toEqual([expect.objectContaining({ state: 'completed' })]);
    await worker.processQueue();
    expect(evaluate).toHaveBeenCalledTimes(2);
  });

  it('rejects a request the SDK refused before sending it, instead of calling its cost uncertain', async () => {
    const post = await englishSubject('Refused before any send');
    candidates(post.id);
    respondWith([]);
    await padBatch(1);
    const evaluate = vi.fn(async () => {
      // The SDK's own contract check: no status, no Kaana request id.
      throw new KaanaInvalidRequestError({
        code: 'invalid_request',
        message: 'The request does not satisfy the contract.',
        status: null,
        requestId: null,
        retryable: false,
      });
    });
    const worker = new PostClassificationService({ release, evaluate });
    await worker.processQueue();
    await worker.processQueue();
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(await ledgerOf(post.id)).toEqual([expect.objectContaining({ state: 'rejected' })]);
  });

  it('sends nothing once the daily limit is reached', async () => {
    const post = await englishSubject('Over the daily limit');
    candidates(post.id);
    respondWith([]);
    await padBatch(1);
    vi.spyOn(evaluationRepository, 'countTodaysPostEvaluationClaims').mockResolvedValue(
      JEV_SHADOW_DAILY_LIMIT,
    );
    const evaluate = vi.fn();
    await new PostClassificationService({ release, evaluate }).processQueue();
    expect(evaluate).not.toHaveBeenCalled();
    expect(await ledgerOf(post.id)).toEqual([]);
  });

  it('finishes canonical classification while a slow shadow evaluation is still pending', async () => {
    const post = await englishSubject('Synthetic slow projection');
    candidates(post.id);
    await padBatch(1);
    respondWith([]);
    let finish: ((value: jevShadow.ShadowSignals) => void) | undefined;
    const projection = new Promise<jevShadow.ShadowSignals>((resolve) => {
      finish = resolve;
    });
    const evaluate = vi.fn(() => projection);
    const pending = new PostClassificationService({ release, evaluate }).processQueue();
    try {
      // Both lanes perform real database I/O. Keep the projection unresolved
      // while waiting for canonical completion, including on a loaded CI runner.
      await vi.waitFor(
        async () => {
          expect(evaluate).toHaveBeenCalledTimes(1);
          expect((await classificationOf(post.id)).status).toBe('classified');
        },
        { timeout: 5_000 },
      );
    } finally {
      finish?.(signals);
      await pending;
    }
    expect(await ledgerOf(post.id)).toEqual([expect.objectContaining({ state: 'completed' })]);
  }, 10_000);

  it('aborts a hung evaluator at the cycle deadline and keeps its claim cost-uncertain', async () => {
    const post = await englishSubject('Synthetic hung projection');
    candidates(post.id);
    await padBatch(1);
    respondWith([]);
    let signal: AbortSignal | undefined;
    // Preparation uses real database I/O. Freeze the cycle's clock until the
    // evaluator starts so database load cannot consume the budget first.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const evaluate = vi.fn((input: { signal: AbortSignal }) => {
      signal = input.signal;
      clock.mockRestore();
      return new Promise<jevShadow.ShadowSignals>(() => {});
    });
    const originalTimeout = config.inference.timeoutMs;
    config.inference.timeoutMs = 500;
    try {
      await new PostClassificationService({ release, evaluate }).processQueue();
    } finally {
      clock.mockRestore();
      config.inference.timeoutMs = originalTimeout;
    }
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
    expect(await ledgerOf(post.id)).toEqual([expect.objectContaining({ state: 'cost_uncertain' })]);
  });

  it('does not claim or send when preparation exhausts the cycle deadline', async () => {
    const post = await englishSubject('Synthetic slow preparation');
    await padBatch(1);
    respondWith([]);
    const originalTimeout = config.inference.timeoutMs;
    config.inference.timeoutMs = 500;
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const listCandidates = vi
      .spyOn(evaluationRepository, 'listShadowCandidates')
      .mockImplementation(async () => {
        clock.mockReturnValue(start + config.inference.timeoutMs);
        return [post.id];
      });
    const evaluate = vi.fn();
    try {
      await new PostClassificationService({ release, evaluate }).processQueue();
    } finally {
      clock.mockRestore();
      config.inference.timeoutMs = originalTimeout;
    }
    expect(listCandidates).toHaveBeenCalledTimes(1);
    expect(evaluate).not.toHaveBeenCalled();
    expect(await ledgerOf(post.id)).toEqual([]);
  });

  it('recovers missing usage in the cycle without evaluating the original claim again', async () => {
    const post = await englishSubject('Synthetic recovery');
    candidates();
    const claim = await claimPostEvaluation(post.id, release, new Date(Date.now() + 60_000));
    if (!claim) throw new Error('Missing synthetic claim');
    await markPostEvaluationUncertain(claim);
    await padBatch(0);
    respondWith([]);
    const readOriginal = vi.fn(async (_key: string, _signal?: AbortSignal) => ({
      status: 'reconciled_result_missing' as const,
      requestId: 'original-usage',
      model: answering,
      attribution: {
        applicationId: 'worker-app',
        credentialId: 'worker-credential',
        environment: 'production' as const,
      },
      outcome: 'completed' as const,
      usageSource: 'provider_reported' as const,
      units: [{ unit: 'input_tokens', quantity: 17 }],
      settledAt: '2026-10-04T00:00:00.000Z',
      providerCost: 'unknown' as const,
      economics: {
        kind: 'internal_usage' as const,
        customerCharge: 'not_charged' as const,
        tariff: { status: 'unpriced' as const, priceVersionId: null },
      },
    }));
    const evaluate = vi.fn();
    await new PostClassificationService({
      release,
      evaluate,
      receiptReader: { readOriginal },
    }).processQueue();
    expect(readOriginal).toHaveBeenCalledWith(claim.id, expect.any(AbortSignal));
    expect(evaluate).not.toHaveBeenCalled();
    expect((await ledgerOf(post.id))[0]).toMatchObject({
      state: 'cost_uncertain',
      sdkReceipt: null,
      usageReconciliation: { status: 'reconciled_result_missing' },
    });
  });
});
