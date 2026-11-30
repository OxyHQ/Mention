/**
 * "Show less like this" over real rows: what saying it keeps, what it does to
 * that reader's recommendations, that it does nothing to anybody else's however
 * many say it, and what each `QUALITY_FEEDBACK` mode changes. Every body is
 * synthetic.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { MtnConfig, PostType, PostVisibility } from '@mention/shared-types';
import type { SlicedFeedResponse } from '@mention/shared-types';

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

const statements = vi.hoisted(() => ({ failing: false, run: 0 }));
vi.mock('../utils/withStatementTimeout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/withStatementTimeout')>();
  return {
    ...actual,
    withStatementTimeout: (...args: Parameters<typeof actual.withStatementTimeout>) => {
      statements.run += 1;
      return statements.failing
        ? Promise.reject(new Error('statement unavailable'))
        : actual.withStatementTimeout(...args);
    },
  };
});

const access = vi.hoisted(() => ({ readable: true }));
vi.mock('../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: vi.fn(async () => access.readable),
}));

vi.mock('../services/posts/PostHydrationService', () => ({
  postHydrationService: {
    hydrateSlices: vi.fn(async (slices: unknown[]) => slices),
    hydratePosts: vi.fn(async (records: unknown[]) => records),
  },
  resolveUserSummaries: vi.fn(async () => new Map()),
}));

import { config } from '../config';
import {
  getLessLikeThisAvailability,
  sayLessLikeThis,
  takeBackLessLikeThis,
} from '../controllers/posts/lessLikeThis';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { loadPostRecords } from '../db/posts/postRepository';
import type { PostRecordInput } from '../db/posts/postRecord';
import { accountQuality, qualitySignals } from '../db/schema/quality';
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
  preferenceFrom,
  resetViewerPreferenceReads,
} from '../mtn/feed/recommendation/viewerPreference';
import { resetQualityEvidence } from '../services/quality/consume/evidence';
import { qualityExportRecords } from '../services/quality/store/exportRecords';
import { sayLessLike, takeBackLessLike } from '../services/quality/store/viewerSignals';
import { metrics } from '../utils/metrics';
import { clearPostScope, postScope, seedPosts } from './helpers/postFixtures';

const scope = postScope('quality-feedback');
const author = (label: string) => scope.user(label);
const VIEWER = scope.user('viewer');
const OTHER = scope.user('other-viewer');
const CROWD = Array.from({ length: 6 }, (_, index) => scope.user(`crowd-${index}`));

const quality = config.quality as unknown as {
  feedback: 'off' | 'shadow' | 'enforce';
  signals: 'off' | 'shadow' | 'enforce';
};

let coined = 0;
function coin(): string {
  coined += 1;
  return `z${[...coined.toString(26)].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 26))).join('')}q`;
}
const prose = (): string => Array.from({ length: 12 }, coin).join(' ');
const text = (owner: string): Partial<PostRecordInput> => ({
  oxyUserId: owner,
  content: { variants: [{ source: 'author', text: prose(), tag: 'en' }] },
});

async function seed(inputs: Partial<PostRecordInput>[]): Promise<string[]> {
  return (await seedPosts(scope, inputs)).map((record) => record.id);
}

let pool: string[] = [];

/** The pool in the order given, on a descending score carried by the cursor. */
function source(id: 'pool' | 'scored'): SourceModule {
  return {
    id,
    kind: 'source',
    userComposable: false,
    pagination: id === 'pool' ? 'popular' : 'score',
    gather: async (ctx, _params, cap) => {
      const order = pool;
      const records = new Map((await loadPostRecords(order)).map((record) => [record.id, record]));
      const cursor = ScoreCursor.parse(ctx.cursor);
      return order
        .flatMap((postId, index): CandidatePost[] => {
          const record = records.get(postId);
          const score = order.length - index;
          if (!record || (cursor && score >= cursor.score)) return [];
          return [
            id === 'pool'
              ? { ...record, engagementScore: score }
              : { ...record, finalScore: score },
          ];
        })
        .slice(0, cap);
    },
  };
}

function engine(): FeedEngine {
  const registry = new FeedModuleRegistry();
  registry.register(source('pool'));
  registry.register(source('scored'));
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

const sessionFeed: FeedDefinition = {
  id: 'explore',
  title: 'Discover',
  mode: 'ranked',
  sources: [{ module: 'scored', enabled: true }],
  signals: [],
  filters: [],
  execution: { preScored: true, sessionPagination: true, recommendation: {} },
};

/** Not a recommendation surface: no screen, no preference. */
const plainFeed: FeedDefinition = {
  ...sessionFeed,
  id: 'custom',
  execution: { preScored: true },
};

const ids = (response: SlicedFeedResponse): string[] =>
  response.items.map((item) => (item as unknown as { id: string }).id);

const reader = (
  id: string = VIEWER,
  extra: Partial<FeedEngineContext> = {},
): FeedEngineContext => ({ currentUserId: id, followingIds: [], ...extra });

async function serve(definition: FeedDefinition, context: FeedEngineContext, limit = 10) {
  return ids(await engine().run(definition, context, { limit }));
}

const viewerEffects = () =>
  Object.fromEntries(
    metrics
      .getSeries('quality_signals_effect_total')
      .filter((series) => series.labels.source === 'viewer')
      .map((series) => [series.labels.effect, series.sum]),
  );

/**
 * A pool of two posts by one author and four by others, best first (scores 6 to
 * 1), far enough apart that author spacing moves nothing.
 */
async function mixedPool() {
  const [tapped, one, two, same, three, four] = await seed([
    text(author('a')),
    text(author('b')),
    text(author('c')),
    text(author('a')),
    text(author('d')),
    text(author('e')),
  ]);
  pool = [tapped, one, two, same, three, four];
  return { tapped, one, two, same, three, four, all: pool };
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(() => {
  quality.feedback = 'enforce';
  redis.isReady = false;
  redis.entries.clear();
  statements.failing = false;
  access.readable = true;
  resetViewerPreferenceReads();
  resetQualityEvidence();
  metrics.reset();
});

afterEach(async () => {
  quality.feedback = 'off';
  quality.signals = 'off';
  await getDb()
    .delete(qualitySignals)
    .where(inArray(qualitySignals.actorOxyUserId, [VIEWER, OTHER, ...CROWD]));
  await getDb()
    .delete(accountQuality)
    .where(inArray(accountQuality.oxyUserId, [author('a')]));
  await clearPostScope(scope);
});

describe('what saying it keeps', () => {
  const held = (actor: string) =>
    getDb().select().from(qualitySignals).where(eq(qualitySignals.actorOxyUserId, actor));

  it('keeps one signal per reader and post, revocable and reinstatable', async () => {
    const [post] = await seed([text(author('a'))]);

    expect(await sayLessLike(VIEWER, post)).toBe('recorded');
    expect(await sayLessLike(VIEWER, post)).toBe('unchanged');
    expect(await held(VIEWER)).toMatchObject([
      {
        source: 'viewer',
        sourceRef: post,
        reason: 'less_like_this',
        postId: post,
        subjectOxyUserId: author('a'),
        revokedAt: null,
      },
    ]);

    expect(await takeBackLessLike(VIEWER, post)).toBe(true);
    expect(await takeBackLessLike(VIEWER, post)).toBe(false);
    expect((await held(VIEWER))[0].revokedAt).toBeInstanceOf(Date);
    expect(await sayLessLike(VIEWER, post)).toBe('recorded');
    expect(await held(VIEWER)).toMatchObject([{ revokedAt: null }]);
  });

  it('is about the post a repost carries', async () => {
    const [original] = await seed([text(author('a'))]);
    const [repost] = await seed([
      { oxyUserId: author('b'), boostOf: original, type: PostType.REPOST },
    ]);

    await sayLessLike(VIEWER, repost);
    expect(await held(VIEWER)).toMatchObject([{ postId: original, subjectOxyUserId: author('a') }]);
    expect(await takeBackLessLike(VIEWER, repost)).toBe(true);
  });

  it('refuses a post that is not public, is the reader’s own, or is not there', async () => {
    const [hidden, own] = await seed([
      { ...text(author('a')), visibility: PostVisibility.PRIVATE },
      text(VIEWER),
    ]);
    expect(await sayLessLike(VIEWER, hidden)).toBe('not_found');
    expect(await sayLessLike(VIEWER, own)).toBe('own_post');
    expect(await sayLessLike(VIEWER, 'quality-feedback-missing')).toBe('not_found');
    expect(await held(VIEWER)).toEqual([]);
  });

  it('is in the export of the reader who said it, and of nobody else', async () => {
    const [post] = await seed([text(author('a'))]);
    await sayLessLike(VIEWER, post);
    const exported = async (id: string) => {
      const records: unknown[] = [];
      for await (const record of qualityExportRecords(id, 10)) records.push(record);
      return records;
    };
    expect(await exported(VIEWER)).toHaveLength(1);
    expect(await exported(author('a'))).toEqual([]);
  });
});

describe('the reader’s own recommendations', () => {
  it('leaves the post out and holds the author’s others back on the popular page', async () => {
    const { tapped, one, two, same, three, four } = await mixedPool();
    await sayLessLike(VIEWER, tapped);

    expect(await serve(popularFeed, reader(), 3)).toEqual([one, two, three]);
    // A short page is still filled: nothing but the tapped post is removed.
    expect(await serve(popularFeed, reader())).toEqual([one, two, three, four, same]);
  });

  it('ranks the author lower in a session, and undoing restores the page', async () => {
    const { tapped, one, two, same, three, four, all } = await mixedPool();
    redis.isReady = true;
    await sayLessLike(VIEWER, tapped);
    // Its score of 3, halved, falls between 2 and 1.
    expect(await serve(sessionFeed, reader())).toEqual([one, two, three, same, four]);

    await takeBackLessLike(VIEWER, tapped);
    expect(await serve(sessionFeed, reader())).toEqual(all);
  });

  it('applies to the posts a session still holds, from its next page', async () => {
    const seeded = await seed(
      ['b', 'c', 'a', 'd', 'a', 'e', 'f'].map((label) => text(author(label))),
    );
    const [first, second, tapped, d, same, e, f] = seeded;
    pool = seeded;
    redis.isReady = true;
    const next = async (cursor?: string) =>
      engine().run(sessionFeed, reader(), { limit: 2, cursor });

    const one = await next();
    expect(ids(one)).toEqual([first, second]);
    await sayLessLike(VIEWER, tapped);
    const two = await next(one.nextCursor);
    expect(ids(two)).toEqual([d, e]);
    // The author's other post scored 3; halved, it falls between 2 and 1.
    expect(ids(await next(two.nextCursor))).toEqual([same, f]);
  });

  it('keeps a followed author where they are, and drops only the post tapped', async () => {
    const { tapped, one, two, same, three, four } = await mixedPool();
    redis.isReady = true;
    await sayLessLike(VIEWER, tapped);

    const follower = reader(VIEWER, { followingIds: [author('a')] });
    expect(await serve(sessionFeed, follower)).toEqual([one, two, same, three, four]);
  });

  it('weighs an author the app only learned the reader liked', async () => {
    const { tapped, one, two, same, three, four } = await mixedPool();
    redis.isReady = true;
    await sayLessLike(VIEWER, tapped);

    const learned = reader(VIEWER, {
      userBehavior: { preferredAuthors: [{ authorId: author('a'), weight: 1 }] },
    });
    expect(await serve(sessionFeed, learned)).toEqual([one, two, three, same, four]);
  });

  it('touches no surface that is not a recommendation', async () => {
    const { tapped } = await mixedPool();
    await sayLessLike(VIEWER, tapped);
    statements.run = 0;
    expect(await serve(plainFeed, reader())).toContain(tapped);
    expect(statements.run).toBe(0);
  });
});

describe('everybody else', () => {
  it('is not touched, however many people say it', async () => {
    const { tapped, all } = await mixedPool();
    redis.isReady = true;
    for (const person of CROWD) await sayLessLike(person, tapped);
    // Neither does the judge's side read them: with stored signals enforced too.
    quality.signals = 'enforce';
    resetQualityEvidence();

    for (const context of [reader(OTHER), { currentUserId: undefined }]) {
      redis.entries.clear();
      expect(await serve(sessionFeed, context)).toEqual(all);
    }
    expect(await serve(popularFeed, reader(OTHER))).toEqual(all);
    expect(
      metrics.getCounter('quality_viewer_signal_total', { op: 'say', people: '5+' }),
    ).toBeGreaterThan(0);
  });
});

describe('the switch and failure', () => {
  it('reads nothing when off', async () => {
    const { tapped, all } = await mixedPool();
    await sayLessLike(VIEWER, tapped);
    quality.feedback = 'off';
    statements.run = 0;

    expect(await serve(popularFeed, reader())).toEqual(all);
    expect(statements.run).toBe(0);
  });

  it('counts in shadow and serves the same page', async () => {
    const { tapped, all } = await mixedPool();
    redis.isReady = true;
    await sayLessLike(VIEWER, tapped);
    quality.feedback = 'shadow';

    expect(await serve(sessionFeed, reader())).toEqual(all);
    expect(viewerEffects()).toEqual({ reject: 1, weigh: 1 });
  });

  it('serves today’s page when the preference cannot be read', async () => {
    const { tapped, all } = await mixedPool();
    await sayLessLike(VIEWER, tapped);
    statements.failing = true;

    expect(await serve(popularFeed, reader())).toEqual(all);
    expect(
      metrics.getCounter('quality_evidence_unavailable_total', { consumer: 'preference' }),
    ).toBe(1);
  });
});

describe('what a preference adds up to', () => {
  const { viewerPreference } = MtnConfig.feed.qualitySignals;
  const post = (id: string, owner: string, topic?: string): CandidatePost =>
    ({
      id,
      oxyUserId: owner,
      postClassification: topic ? { topics: [topic] } : undefined,
    }) as CandidatePost;
  const said = (postId: string, owner: string, topic: string | null = null) => ({
    postId,
    subjectOxyUserId: owner,
    topic,
  });
  const nobody = () => false;

  it('ranks an author lower for one tap, and further for two, never to nothing', () => {
    const [once, twice] = viewerPreference.authorWeights;
    expect(preferenceFrom([said('1', 'a')], nobody).weight(post('x', 'a'))).toBe(once);
    const many = preferenceFrom(
      [said('1', 'a'), said('2', 'a'), said('3', 'a'), said('4', 'a')],
      nobody,
    );
    expect(many.weight(post('x', 'a'))).toBe(twice);
    expect(twice).toBeGreaterThan(0);
    expect(many.excludes(post('x', 'a'))).toBe(false);
  });

  it('takes a topic into account only once it was said several times', () => {
    const taps = Array.from({ length: viewerPreference.topicRepeats }, (_, index) =>
      said(`${index}`, `author-${index}`, 'cats'),
    );
    const other = post('x', 'someone', 'cats');
    expect(preferenceFrom(taps.slice(1), nobody).weight(other)).toBe(1);
    expect(preferenceFrom(taps, nobody).weight(other)).toBe(viewerPreference.topicWeight);
    expect(preferenceFrom(taps, () => true).weight(other)).toBe(1);
  });

  it('leaves out the post said, and a repost of it', () => {
    const preference = preferenceFrom([said('1', 'a')], nobody);
    expect(preference.excludes(post('1', 'a'))).toBe(true);
    expect(preference.excludes({ ...post('2', 'b'), boostOf: '1' })).toBe(true);
    expect(preference.excludes(post('3', 'a'))).toBe(false);
  });
});

describe('the endpoints', () => {
  const call = async (
    handler: typeof sayLessLikeThis | typeof getLessLikeThisAvailability,
    postId: string,
    userId: string | undefined = VIEWER,
  ) => {
    const answer = { status: 200, body: undefined as unknown };
    const res = {
      status(code: number) {
        answer.status = code;
        return this;
      },
      json(body: unknown) {
        answer.body = body;
        return this;
      },
    };
    await handler(
      { params: { id: postId }, user: userId ? { id: userId } : undefined } as never,
      res as never,
    );
    return answer;
  };

  it('offers it unless off, and refuses to record while off', async () => {
    const [post] = await seed([text(author('a'))]);
    for (const [mode, enabled] of [
      ['off', false],
      ['shadow', true],
      ['enforce', true],
    ] as const) {
      quality.feedback = mode;
      expect((await call(getLessLikeThisAvailability, post)).body).toEqual({ enabled });
    }
    quality.feedback = 'off';
    expect((await call(sayLessLikeThis, post)).status).toBe(404);
  });

  it('records for a reader who may read the post, and takes it back whatever the switch', async () => {
    const [post, own] = await seed([text(author('a')), text(VIEWER)]);
    expect((await call(sayLessLikeThis, post, '')).status).toBe(401);
    access.readable = false;
    expect((await call(sayLessLikeThis, post)).status).toBe(404);
    access.readable = true;
    expect((await call(sayLessLikeThis, own)).status).toBe(400);
    expect(await call(sayLessLikeThis, post)).toEqual({ status: 200, body: { recorded: true } });
    quality.feedback = 'off';
    expect(await call(takeBackLessLikeThis, post)).toEqual({
      status: 200,
      body: { recorded: false },
    });
  });
});
