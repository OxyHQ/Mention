/**
 * `QUALITY_SIGNALS` over real rows: what recommendations, ranking, search and
 * import read of the stored notes and signals, what each mode changes, that a
 * reader's own choices stay out of reach, and that an unreadable store changes
 * nothing. Every body is synthetic.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inArray } from 'drizzle-orm';
import { MtnConfig, PostType, PostVisibility } from '@mention/shared-types';
import type { MediaItem, SlicedFeedResponse } from '@mention/shared-types';

const redis = vi.hoisted(() => {
  const entries = new Map<string, string>();
  return {
    isReady: false,
    entries,
    get: vi.fn(async (key: string) => entries.get(key) ?? null),
    mGet: vi.fn(async (keys: string[]) => keys.map(() => null)),
    setEx: vi.fn(async () => 'OK'),
    del: vi.fn(async () => 0),
    eval: vi.fn(async (_script: string, options: { keys: string[]; arguments: string[] }) => {
      entries.set(options.keys[0], options.arguments[0]);
      return 1;
    }),
  };
});
vi.mock('../utils/redis', () => ({
  getRedisClient: () => redis,
  closeRedisConnection: vi.fn(async () => undefined),
  reportRedisConnectionFailure: vi.fn(),
}));

/** Statements failing by the timeout that names their reader, and those run. */
const statements = vi.hoisted(() => ({ failing: new Set<number>(), run: [] as number[] }));
vi.mock('../utils/withStatementTimeout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/withStatementTimeout')>();
  return {
    ...actual,
    withStatementTimeout: (...args: Parameters<typeof actual.withStatementTimeout>) => {
      statements.run.push(args[0]);
      return statements.failing.has(args[0])
        ? Promise.reject(new Error('statement unavailable'))
        : actual.withStatementTimeout(...args);
    },
  };
});

vi.mock('../services/posts/PostHydrationService', () => ({
  postHydrationService: {
    hydrateSlices: vi.fn(async (slices: unknown[]) => slices),
    hydratePosts: vi.fn(async (records: unknown[]) => records),
  },
  resolveUserSummaries: vi.fn(async () => new Map()),
}));

import { config } from '../config';
import { admitImports, type ImportOrigin } from '../connectors/shared/admissionPolicy';
import { writeAccountNotes } from '../db/quality/accountQualityRepository';
import { recordQualitySignal, revokeQualitySignal } from '../db/quality/qualitySignalRepository';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { loadPostRecords, assembleShellRecords } from '../db/posts/postRepository';
import type { PostRecordInput } from '../db/posts/postRecord';
import { postSubscriptions } from '../db/schema/engagement';
import { posts } from '../db/schema/posts';
import { accountQuality, postQuality, qualitySignals } from '../db/schema/quality';
import { ScoreCursor } from '../mtn/feed/CursorBuilder';
import { FeedEngine } from '../mtn/feed/engine/FeedEngine';
import { FeedModuleRegistry } from '../mtn/feed/engine/FeedModuleRegistry';
import type {
  CandidatePost,
  FeedDefinition,
  FeedEngineContext,
  SourceModule,
} from '../mtn/feed/engine/types';
import {
  previousRecommendationCacheNamespace,
  recommendationCacheNamespace,
} from '../mtn/feed/recommendation/policy';
import { listSubscriptionService } from '../services/accounts/ListSubscriptionService';
import { resetQualityEvidence } from '../services/quality/consume/evidence';
import {
  loadStoredAuthorHistories,
  resetStoredAuthorHistories,
} from '../services/quality/consume/importHistory';
import { QUALITY_CONSUME_LIMITS } from '../services/quality/consume/limits';
import { orderSearchPage } from '../services/quality/consume/search';
import { forgetAuthorImageHistory } from '../services/quality/store/accountHistory';
import { metrics } from '../utils/metrics';
import type { OxyClient } from '../utils/privacyHelpers';
import { clearFederationScope, federationScope, seedActor } from './helpers/federationFixtures';
import { clearPostScope, postScope, seedPosts } from './helpers/postFixtures';

const scope = postScope('quality-signals');
const remote = federationScope('quality-signals');
const author = (label: string) => scope.user(label);
const VIEWER = scope.user('viewer');
const FARM = author('farm');

const quality = config.quality as unknown as { signals: 'off' | 'shadow' | 'enforce' };
const federation = config.federation as unknown as { importAdmission: string };
const { revision } = MtnConfig.feed.recommendationQuality;
const { imageFarm } = MtnConfig.feed.recommendationQuality;
const IMAGE: MediaItem = { id: 'quality-signals-image', type: 'image' };

let coined = 0;
/** A word no earlier call produced, spelled in letters only. */
function coin(): string {
  coined += 1;
  return `q${[...coined.toString(26)].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 26))).join('')}z`;
}
const prose = (): string => Array.from({ length: 12 }, coin).join(' ');

const text = (owner: string, body = prose()): Partial<PostRecordInput> => ({
  oxyUserId: owner,
  content: { variants: [{ source: 'author', text: body, tag: 'en' }] },
});
const image = (owner: string): Partial<PostRecordInput> => ({
  oxyUserId: owner,
  type: PostType.IMAGE,
  content: { variants: [{ source: 'author', text: '', tag: 'en' }], media: [IMAGE] },
  visibility: PostVisibility.PUBLIC,
});

async function seed(inputs: Partial<PostRecordInput>[]): Promise<string[]> {
  return (await seedPosts(scope, inputs)).map((record) => record.id);
}

const ruling = (ref: string, about: { postId?: string; subjectOxyUserId?: string }) =>
  recordQualitySignal({
    source: 'jury',
    sourceRef: `quality-signals-${ref}`,
    verdict: 'junk',
    ...about,
  });

const verdict = (postId: string, judge: 'rules' | 'vision', said: 'junk' | 'keep') =>
  getDb()
    .insert(postQuality)
    .values({
      postId,
      judge,
      verdict: said,
      reason: judge === 'rules' ? 'image_farm' : null,
      revision: judge === 'rules' ? revision : MtnConfig.feed.qualitySignals.visionRevision,
      judgedAt: new Date(),
    });

/** A note saying all of an account's recent posts are junk. */
const poorNote = (oxyUserId: string, shortCaptionImages = 0) =>
  writeAccountNotes(
    [
      {
        oxyUserId,
        sample: 20,
        shortCaptionImages,
        junk: 20,
        revision,
        reviewedAt: new Date(),
      },
    ],
    getDb(),
  );

let pool: string[] = [];

/** The pool in the order given, on a descending score: popular rows or scored shells. */
function source(id: 'pool' | 'shells'): SourceModule {
  return {
    id,
    kind: 'source',
    userComposable: false,
    pagination: id === 'pool' ? 'popular' : 'score',
    gather: async (ctx, _params, cap) => {
      const order = pool;
      const records: CandidatePost[] =
        id === 'pool'
          ? await loadPostRecords(order)
          : assembleShellRecords(
              await getDb().select().from(posts).where(inArray(posts.id, order)),
            );
      const byId = new Map(records.map((record) => [record.id, record]));
      const cursor = ScoreCursor.parse(ctx.cursor);
      return order
        .flatMap((postId, index) => {
          const record = byId.get(postId);
          const score = order.length - index;
          if (!record || (cursor && score >= cursor.score)) return [];
          if (id === 'pool') return [{ ...record, engagementScore: score }];
          record.finalScore = score;
          record._unassembled = true;
          return [record];
        })
        .slice(0, cap);
    },
  };
}

function engine(): FeedEngine {
  const registry = new FeedModuleRegistry();
  registry.register(source('pool'));
  registry.register(source('shells'));
  return new FeedEngine(registry);
}

const popularFeed: FeedDefinition = {
  id: 'for_you',
  title: 'For You',
  mode: 'ranked',
  sources: [],
  signals: [],
  filters: [],
  execution: { neverBlank: true, popularFallback: 'pool', recommendation: {} },
};

/** Explore as it runs: pre-scored shells, kept in a ranked session. */
const sessionFeed: FeedDefinition = {
  id: 'explore',
  title: 'Discover',
  mode: 'ranked',
  sources: [{ module: 'shells', enabled: true }],
  signals: [],
  filters: [],
  execution: { preScored: true, sessionPagination: true, recommendation: {} },
};

const ids = (response: SlicedFeedResponse): string[] =>
  response.items.map((item) => (item as unknown as { id: string }).id);

async function serve(definition: FeedDefinition, context: FeedEngineContext = anonymous) {
  return ids(await engine().run(definition, context, { limit: 10 }));
}

const anonymous: FeedEngineContext = { currentUserId: undefined };

const effects = (consumer: string) =>
  Object.fromEntries(
    metrics
      .getSeries('quality_signals_effect_total')
      .filter((series) => series.labels.consumer === consumer)
      .map((series) => [`${series.labels.effect}:${series.labels.source}`, series.sum]),
  );

const evidenceReads = () =>
  statements.run.filter((ms) => ms === QUALITY_CONSUME_LIMITS.readTimeoutMs).length;

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(() => {
  quality.signals = 'enforce';
  redis.isReady = false;
  redis.entries.clear();
  statements.failing.clear();
  statements.run.length = 0;
  resetQualityEvidence();
  resetStoredAuthorHistories();
  forgetAuthorImageHistory([FARM]);
  metrics.reset();
});

afterEach(async () => {
  quality.signals = 'off';
  const accounts = ['viewer', 'farm', 'poor', 'good', 'a', 'b', 'c', 'importer'].map(author);
  await getDb().delete(qualitySignals).where(inArray(qualitySignals.subjectOxyUserId, accounts));
  await getDb().delete(accountQuality).where(inArray(accountQuality.oxyUserId, accounts));
  await getDb()
    .delete(postSubscriptions)
    .where(inArray(postSubscriptions.subscriberId, [author('viewer')]));
  await clearPostScope(scope);
  await clearFederationScope(remote);
});

describe('recommendations', () => {
  async function ruledPool() {
    const [ruled, kept] = await seed([text(author('a')), text(author('b'))]);
    await ruling('case-1', { postId: ruled, subjectOxyUserId: author('a') });
    pool = [ruled, kept];
    return { ruled, kept };
  }

  it('reads nothing and changes nothing when off', async () => {
    const { ruled, kept } = await ruledPool();
    quality.signals = 'off';

    expect(await serve(popularFeed)).toEqual([ruled, kept]);
    expect(evidenceReads()).toBe(0);
    expect(effects('recommendation')).toEqual({});
  });

  it('counts what it would change in shadow, and serves the same page', async () => {
    const { ruled, kept } = await ruledPool();
    quality.signals = 'shadow';

    expect(await serve(popularFeed)).toEqual([ruled, kept]);
    expect(effects('recommendation')).toEqual({ 'reject:jury': 1 });
  });

  it('removes a ruled post under enforce, and brings it back once revoked', async () => {
    const { ruled, kept } = await ruledPool();
    expect(await serve(popularFeed)).toEqual([kept]);

    await revokeQualitySignal({ source: 'jury', sourceRef: 'quality-signals-case-1' });
    resetQualityEvidence();
    expect(await serve(popularFeed)).toEqual([ruled, kept]);
  });

  it('never touches what the reader chose', async () => {
    const { ruled, kept } = await ruledPool();
    const follower: FeedEngineContext = { currentUserId: VIEWER, followingIds: [author('a')] };

    expect(await serve(popularFeed, follower)).toEqual([ruled, kept]);
  });

  it('serves today’s page when the evidence cannot be read', async () => {
    const { ruled, kept } = await ruledPool();
    statements.failing.add(QUALITY_CONSUME_LIMITS.readTimeoutMs);

    expect(await serve(popularFeed)).toEqual([ruled, kept]);
    expect(
      metrics.getCounter('quality_evidence_unavailable_total', { consumer: 'recommendation' }),
    ).toBe(1);
    // Rests: the next page asks the database for nothing.
    statements.run.length = 0;
    expect(await serve(popularFeed)).toEqual([ruled, kept]);
    expect(evidenceReads()).toBe(0);
  });

  it('lets a model clear what the rules reject, and reject what they pass', async () => {
    const farm = await seed(Array.from({ length: imageFarm.minSample }, () => image(FARM)));
    const [passed] = await seed([text(author('a'))]);
    await verdict(farm[0], 'vision', 'keep');
    await verdict(passed, 'vision', 'junk');
    pool = [farm[0], farm[1], passed];

    expect(await serve(popularFeed)).toEqual([farm[0]]);
    expect(effects('recommendation')).toEqual({ 'keep:vision': 1, 'reject:vision': 1 });
  });

  it('uses a stored rejection when the account’s history cannot be read', async () => {
    const [held, unheld] = await seed([image(FARM), image(FARM)]);
    await verdict(held, 'rules', 'junk');
    pool = [held, unheld];
    statements.failing.add(imageFarm.queryTimeoutMs);

    expect(await serve(popularFeed)).toEqual([unheld]);
  });

  it('keeps one query’s worth of evidence per page, and the rulings for a minute', async () => {
    await ruledPool();
    await serve(popularFeed);
    expect(evidenceReads()).toBe(2);
    statements.run.length = 0;
    await serve(popularFeed);
    expect(evidenceReads()).toBe(1);
  });
});

describe('what comes back around the screen', () => {
  const threaded: FeedDefinition = {
    ...sessionFeed,
    execution: { ...sessionFeed.execution, replyContext: true, threadGrouping: true },
  };

  /** A reply by one stranger to a post of another, which only the slicer fetches. */
  async function reply() {
    const [parent] = await seed([text(author('a'))]);
    const [answer] = await seed([
      { ...text(author('b')), parentPostId: parent, isReply: true, threadId: parent },
    ]);
    pool = [answer];
    redis.isReady = true;
    return { parent, answer };
  }

  const shown = async (context: FeedEngineContext = anonymous) => {
    const response = await engine().run(threaded, context, { limit: 10 });
    return response.slices.flatMap((slice) =>
      slice.items.map((item) => (item.post as unknown as { id: string }).id),
    );
  };

  it('leaves a ruled post out of a stranger’s thread context', async () => {
    const { parent, answer } = await reply();
    await ruling('parent', { postId: parent });

    expect(await shown()).toEqual([answer]);
  });

  it('shows that context to a reader who follows its author, and in shadow', async () => {
    const { parent, answer } = await reply();
    await ruling('parent', { postId: parent });

    expect(await shown({ currentUserId: VIEWER, followingIds: [author('a')] })).toEqual([
      parent,
      answer,
    ]);
    quality.signals = 'shadow';
    redis.entries.clear();
    expect(await shown()).toEqual([parent, answer]);
  });

  it('leaves a ruled continuation out of a stranger’s own thread', async () => {
    const [root] = await seed([text(author('a'))]);
    const [more] = await seed([
      { ...text(author('a')), parentPostId: root, isReply: true, threadId: root },
    ]);
    await getDb()
      .update(posts)
      .set({ threadId: root })
      .where(inArray(posts.id, [root]));
    await ruling('more', { postId: more });
    pool = [root];
    redis.isReady = true;

    expect(await shown()).toEqual([root]);
  });

  it('leaves out a repost of a ruled post', async () => {
    const [original, kept] = await seed([text(author('a')), text(author('c'))]);
    const [repost] = await seed([
      { oxyUserId: author('b'), boostOf: original, type: PostType.REPOST },
    ]);
    await ruling('original', { postId: original });
    pool = [repost, kept];

    expect(await serve(popularFeed)).toEqual([kept]);
  });

  it('drops a post a session still holds once it is ruled', async () => {
    const seeded = await seed(['a', 'b', 'c'].map((label) => text(author(label))));
    pool = seeded;
    redis.isReady = true;
    const first = await engine().run(sessionFeed, anonymous, { limit: 1 });
    expect(ids(first)).toEqual([seeded[0]]);

    await ruling('held', { postId: seeded[1] });
    resetQualityEvidence();
    const second = await engine().run(sessionFeed, anonymous, {
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(ids(second)).toEqual([seeded[2]]);
  });
});

describe('the signed-out page cache', () => {
  it('keeps pages built with the evidence apart, and stands the old page in', () => {
    quality.signals = 'off';
    const plain = recommendationCacheNamespace('explore', 'anon');
    quality.signals = 'shadow';
    expect(recommendationCacheNamespace('explore', 'anon')).toBe(plain);
    quality.signals = 'enforce';
    expect(recommendationCacheNamespace('explore', 'anon')).not.toBe(plain);
    expect(previousRecommendationCacheNamespace('explore', 'anon')).toBe(plain);
    expect(recommendationCacheNamespace('following', 'anon')).toBe('anon');
  });
});

describe('ranking', () => {
  async function weighedPool() {
    const [poor, good] = await seed([text(author('poor')), text(author('good'))]);
    await poorNote(author('poor'));
    pool = [poor, good];
    redis.isReady = true;
    return { poor, good };
  }

  it('ranks a poor account’s post lower, and still serves it', async () => {
    // Scores 3 and 2: the weight at all junk (0.6) puts the first below.
    const [poor, good, last] = await seed([
      text(author('poor')),
      text(author('good')),
      text(author('c')),
    ]);
    await poorNote(author('poor'));
    pool = [poor, good, last];
    redis.isReady = true;

    expect(await serve(sessionFeed)).toEqual([good, poor, last]);
    expect(effects('recommendation')).toEqual({ 'weigh:account': 1 });
  });

  it('leaves the order in shadow', async () => {
    const { poor, good } = await weighedPool();
    quality.signals = 'shadow';
    expect(await serve(sessionFeed)).toEqual([poor, good]);
  });

  it('never ranks an artist’s writing down for their drawings', async () => {
    const [written, good] = await seed([text(author('poor')), text(author('good'))]);
    // Fifteen wordless pictures the farm rule rejects, five written posts it keeps.
    await writeAccountNotes(
      [
        {
          oxyUserId: author('poor'),
          sample: 20,
          shortCaptionImages: 15,
          junk: 15,
          revision,
          reviewedAt: new Date(),
        },
      ],
      getDb(),
    );
    pool = [written, good];
    redis.isReady = true;

    expect(await serve(sessionFeed)).toEqual([written, good]);
    expect(effects('recommendation')).toEqual({});
  });

  it('does not weigh an account the reader follows', async () => {
    const { poor, good } = await weighedPool();
    const follower: FeedEngineContext = { currentUserId: VIEWER, followingIds: [author('poor')] };
    expect(await serve(sessionFeed, follower)).toEqual([poor, good]);
  });

  it('weighs a ranked page too, and its next page neither repeats nor skips', async () => {
    const seeded = await seed([text(author('poor')), text(author('good')), text(author('c'))]);
    await poorNote(author('poor'));
    pool = seeded;
    const ranked: FeedDefinition = {
      ...sessionFeed,
      execution: { sessionPagination: true, recommendation: {} },
    };
    redis.isReady = true;

    const first = await engine().run(ranked, anonymous, { limit: 2 });
    const second = await engine().run(ranked, anonymous, { limit: 2, cursor: first.nextCursor });
    expect([...ids(first), ...ids(second)].sort()).toEqual([...seeded].sort());
    expect(ids(first)).not.toContain(seeded[0]);
  });
});

describe('search', () => {
  const browsing = { textQuery: 'words' };
  const following = (...followed: string[]): OxyClient =>
    ({
      follows: { following: async () => followed.map((id) => ({ id })) },
    }) as unknown as OxyClient;

  async function page() {
    const [ruled, stored, plain] = await seed([
      text(author('a')),
      image(author('b')),
      text(author('c')),
    ]);
    await ruling('search', { postId: ruled, subjectOxyUserId: author('a') });
    await verdict(stored, 'rules', 'junk');
    return [
      { id: ruled, user: { id: author('a') } },
      { id: stored, user: { id: author('b') } },
      { id: plain, user: { id: author('c') } },
    ];
  }
  const order = async (
    results: Awaited<ReturnType<typeof page>>,
    intent: Parameters<typeof orderSearchPage>[1] = browsing,
    viewer: Parameters<typeof orderSearchPage>[2] = { id: undefined, oxyClient: undefined },
  ) => (await orderSearchPage(results, intent, viewer)).map((post) => post.id);

  it('moves held posts below the others and removes none', async () => {
    const results = await page();
    const [ruled, stored, plain] = results.map((post) => post.id);
    expect(await order(results)).toEqual([plain, ruled, stored]);
  });

  it('leaves a search for somebody or something in order', async () => {
    const results = await page();
    const unchanged = results.map((post) => post.id);
    for (const intent of [
      { textQuery: 'words', from: 'someone' },
      { textQuery: 'words', to: 'someone' },
      { textQuery: '"these exact words"' },
      { textQuery: '' },
    ]) {
      expect(await order(results, intent)).toEqual(unchanged);
    }
    expect(evidenceReads()).toBe(0);
  });

  it('leaves followed authors where they are, and the page when follows are unreadable', async () => {
    const results = await page();
    const [ruled, stored, plain] = results.map((post) => post.id);
    const viewer = { id: author('viewer'), oxyClient: following(author('a')) };
    expect(await order(results, browsing, viewer)).toEqual([ruled, plain, stored]);

    const broken = {
      id: author('importer'),
      oxyClient: {
        follows: {
          following: async () => {
            throw new Error('unavailable');
          },
        },
      } as unknown as OxyClient,
    };
    expect(await order(results, browsing, broken)).toEqual([ruled, stored, plain]);
  });

  it('leaves a belled account and a subscribed list’s member where they are', async () => {
    const results = await page();
    const [ruled, stored, plain] = results.map((post) => post.id);
    await getDb()
      .insert(postSubscriptions)
      .values({ subscriberId: author('viewer'), authorId: author('a') });
    const listed = vi
      .spyOn(listSubscriptionService, 'getSubscribedListMemberIds')
      .mockResolvedValueOnce([author('b')]);

    const viewer = { id: author('viewer'), oxyClient: following() };
    expect(await order(results, browsing, viewer)).toEqual([ruled, stored, plain]);
    listed.mockRestore();
  });

  it('keeps the order in shadow', async () => {
    const results = await page();
    quality.signals = 'shadow';
    expect(await order(results)).toEqual(results.map((post) => post.id));
    expect(effects('search')).toEqual({ 'weigh:jury': 1, 'weigh:stored_rules': 1 });
  });
});

describe('import', () => {
  const mode = federation.importAdmission;
  afterEach(() => {
    federation.importAdmission = mode;
  });

  it.each(['anonymous_profile', 'custom_feed'] as const)(
    'drops nothing from what somebody opened (%s)',
    async (origin) => {
      const uri = await farmActor();
      expect(await admit(uri, true, origin)).toBe(1);
      expect(effects('import')).toEqual({});
    },
  );

  async function farmActor() {
    federation.importAdmission = 'enforce';
    const actor = await seedActor(remote, { username: 'farm', oxyUserId: author('importer') });
    await seed([text(author('importer'))]);
    await poorNote(author('importer'), 20);
    return actor.uri;
  }

  const admit = async (
    uri: string,
    unrequested: boolean,
    origin: ImportOrigin = unrequested ? 'discovery_backfill' : 'requested_profile',
  ) =>
    admitImports(
      [
        {
          authorUri: uri,
          stored: false,
          isReply: false,
          read: () => ({ body: '', hasImage: true }),
        },
      ],
      {
        road: 'activitypub_outbox',
        origin,
        unrequested: new Set(unrequested ? [uri] : []),
        storedHistories: await loadStoredAuthorHistories([uri]),
      },
    ).length;

  it('answers an unrequested single post with the account’s note under enforce', async () => {
    const uri = await farmActor();
    expect(await admit(uri, true)).toBe(0);
    // What somebody asked for is never judged.
    expect(await admit(uri, false)).toBe(1);
  });

  it('only counts in shadow, and reads nothing when off', async () => {
    const uri = await farmActor();
    quality.signals = 'shadow';
    expect(await admit(uri, true)).toBe(1);
    expect(effects('import')).toEqual({ 'reject:account': 1 });

    quality.signals = 'off';
    statements.run.length = 0;
    expect(await admit(uri, true)).toBe(1);
    expect(evidenceReads()).toBe(0);
  });

  it('admits as before when the note cannot be read', async () => {
    const uri = await farmActor();
    statements.failing.add(QUALITY_CONSUME_LIMITS.readTimeoutMs);
    expect(await admit(uri, true)).toBe(1);
  });
});
