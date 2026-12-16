/**
 * Recommendation quality through the engine, over real rows: what a page of
 * strangers leaves out, how it refills, and that its cursors neither repeat nor
 * strand a post. Every body is synthetic.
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

const history = vi.hoisted(() => ({ failing: false }));
vi.mock('../utils/withStatementTimeout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/withStatementTimeout')>();
  return {
    ...actual,
    withStatementTimeout: (...args: Parameters<typeof actual.withStatementTimeout>) =>
      history.failing
        ? Promise.reject(new Error('history unavailable'))
        : actual.withStatementTimeout(...args),
  };
});

// Hydration is the one collaborator that would reach Oxy. It passes records
// through, so every id asserted below is a row read out of Postgres.
vi.mock('../services/posts/PostHydrationService', () => ({
  postHydrationService: {
    hydrateSlices: vi.fn(async (slices: unknown[]) => slices),
    hydratePosts: vi.fn(async (records: unknown[]) => records),
  },
  resolveUserSummaries: vi.fn(async () => new Map()),
}));

import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { assembleShellRecords, loadPostRecords } from '../db/posts/postRepository';
import type { PostRecordInput } from '../db/posts/postRecord';
import { screenRecommendations } from '../mtn/feed/recommendation/screenRecommendations';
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
  forgetAuthorImageHistory,
  loadAuthorImageHistories,
} from '../services/quality/store/accountHistory';
import { matchesViewerInterests } from '../mtn/feed/engine/filters';
import { gatherAffinityLane } from '../mtn/feed/feeds/forYouCandidateSources';
import { userPreferenceService } from '../services/feed/UserPreferenceService';
import { loadUserBehavior } from '../db/userProfile/userBehaviorRepository';
import { userBehaviors } from '../db/schema/userProfile';
import { config } from '../config';
import { accountQuality, postQuality } from '../db/schema/quality';
import { accountNoteWriter } from '../services/quality/store/accountNoteStore';
import {
  postVerdictWriter,
  resetPostVerdictStore,
} from '../services/quality/store/postVerdictStore';
import { metrics } from '../utils/metrics';
import { clearPostScope, postScope, seedPost, seedPosts } from './helpers/postFixtures';

const scope = postScope('recommendation-quality');
const author = (label: string) => scope.user(label);
const VIEWER = scope.user('viewer');
const FARM = author('farm');
const ARTIST = author('artist');

const quality = MtnConfig.feed.recommendationQuality as unknown as { enabled: boolean };

const IMAGE: MediaItem = { id: 'recommendation-quality-image', type: 'image' };

const text = (body: string, owner: string): Partial<PostRecordInput> => ({
  oxyUserId: owner,
  content: { variants: [{ source: 'author', text: body, tag: 'en' }] },
});

const image = (body: string, owner: string): Partial<PostRecordInput> => ({
  oxyUserId: owner,
  type: PostType.IMAGE,
  content: { variants: [{ source: 'author', text: body, tag: 'en' }], media: [IMAGE] },
});

let coined = 0;
/** A word no earlier call produced, spelled in letters only. */
function coin(): string {
  coined += 1;
  return `w${[...coined.toString(26)].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 26))).join('')}x`;
}
/** Prose no two calls share, so page variety never reads two fixtures as copies. */
const prose = (): string => Array.from({ length: 12 }, coin).join(' ');

async function seed(inputs: Partial<PostRecordInput>[]): Promise<string[]> {
  return (await seedPosts(scope, inputs)).map((record) => record.id);
}

/** Six wordless pictures: an account that posts nothing else. */
const farmPosts = (owner = FARM) => seed(Array.from({ length: 6 }, () => image('', owner)));

/** An artist who also writes: two wordless drawings among five written posts. */
async function artistPosts(): Promise<string[]> {
  return seed([
    image('', ARTIST),
    image('', ARTIST),
    ...Array.from({ length: 5 }, () => text(prose(), ARTIST)),
  ]);
}

/** Source reads this test has made, and the one (counted from 1) that fails. */
const reads = { made: 0, failOn: 0 };

function countRead(): void {
  reads.made += 1;
  if (reads.made === reads.failOn) throw new Error('statement timeout');
}

/**
 * The pool in the order given, paged on the popular sources' own axis: a
 * descending score carried by the cursor.
 */
function popularPool(ids: () => string[]): SourceModule {
  return {
    id: 'pool',
    kind: 'source',
    userComposable: false,
    pagination: 'popular',
    gather: async (ctx, _params, cap) => {
      countRead();
      const order = ids();
      const records = new Map((await loadPostRecords(order)).map((record) => [record.id, record]));
      const cursor = ScoreCursor.parse(ctx.cursor);
      return order
        .flatMap((id, index) => {
          const record = records.get(id);
          const engagementScore = order.length - index;
          const past = cursor?.fromPopularFallback && engagementScore >= cursor.score;
          return record && !past ? [{ ...record, engagementScore }] : [];
        })
        .slice(0, cap);
    },
  };
}

/** The pool as Explore hands it over: scored shells, without their child rows. */
function shellPool(ids: () => string[]): SourceModule {
  return {
    id: 'shells',
    kind: 'source',
    userComposable: false,
    pagination: 'score',
    gather: async (ctx, _params, cap) => {
      countRead();
      const order = ids();
      const rows = await getDb().select().from(posts).where(inArray(posts.id, order));
      const byId = new Map(assembleShellRecords(rows).map((shell) => [shell.id, shell]));
      const cursor = ScoreCursor.parse(ctx.cursor);
      return order
        .flatMap((id, index) => {
          const shell: CandidatePost | undefined = byId.get(id);
          const finalScore = order.length - index;
          if (!shell || (cursor && finalScore >= cursor.score)) return [];
          shell.finalScore = finalScore;
          shell._unassembled = true;
          return [shell];
        })
        .slice(0, cap);
    },
  };
}

let pool: string[] = [];

function engine(): FeedEngine {
  const registry = new FeedModuleRegistry();
  registry.register(popularPool(() => pool));
  registry.register(shellPool(() => pool));
  return new FeedEngine(registry);
}

/** For You for a reader whose only inventory is the popular fallback. */
const popularFeed: FeedDefinition = {
  id: 'for_you',
  title: 'For You',
  mode: 'ranked',
  sources: [],
  signals: [],
  filters: [],
  execution: { neverBlank: true, popularFallback: 'pool', recommendation: {} },
};

const exploreFeed: FeedDefinition = {
  id: 'explore',
  title: 'Discover',
  mode: 'ranked',
  sources: [{ module: 'shells', enabled: true }],
  signals: [],
  filters: [],
  execution: {
    preScored: true,
    sessionPagination: true,
    recommendation: { variedForEveryone: true },
  },
};

const ids = (response: SlicedFeedResponse): string[] =>
  response.items.map((item) => (item as unknown as { id: string }).id);

async function page(
  definition: FeedDefinition,
  context: FeedEngineContext,
  limit: number,
  cursor?: string,
) {
  return engine().run(definition, context, { limit, cursor });
}

const anonymous: FeedEngineContext = { currentUserId: undefined };

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(() => {
  redis.isReady = false;
  redis.entries.clear();
  history.failing = false;
  reads.made = 0;
  reads.failOn = 0;
  quality.enabled = true;
  forgetAuthorImageHistory([FARM, ARTIST]);
  metrics.reset();
});

afterEach(async () => {
  quality.enabled = true;
  await clearPostScope(scope);
  await getDb()
    .delete(userBehaviors)
    .where(inArray(userBehaviors.oxyUserId, [VIEWER]));
});

describe('account image history', () => {
  it('reads recent public originals only', async () => {
    const owner = author('history');
    forgetAuthorImageHistory([owner]);
    const root = await seedPost(scope, text(prose(), author('other')));
    await seed([
      image('', owner),
      image('short one', owner),
      text(prose(), owner),
      { ...image('', owner), type: PostType.VIDEO },
      { ...image('', owner), parentPostId: root.id, isReply: true },
      { ...image('', owner), boostOf: root.id, type: PostType.REPOST },
      { ...image('', owner), visibility: PostVisibility.PRIVATE },
      { ...image('', owner), status: 'draft' },
    ]);

    const result = await loadAuthorImageHistories([owner, author('nobody')]);
    expect(result.get(owner)).toEqual({ sample: 4, shortCaptionImages: 2 });
    expect(result.get(author('nobody'))).toEqual({ sample: 0, shortCaptionImages: 0 });
  });

  it('shares one read between concurrent pages, across batches', async () => {
    const { authorsPerStatement } = MtnConfig.feed.recommendationQuality.imageFarm;
    const owners = Array.from({ length: authorsPerStatement + 2 }, (_, index) =>
      author(`batched-${index}`),
    );
    forgetAuthorImageHistory(owners);
    await seed([image('', owners[0]), image('', owners.at(-1) as string)]);

    const [first, second] = await Promise.all([
      loadAuthorImageHistories(owners),
      loadAuthorImageHistories(owners),
    ]);
    for (const result of [first, second]) {
      expect(result.size).toBe(owners.length);
      expect(result.get(owners.at(-1) as string)).toEqual({ sample: 1, shortCaptionImages: 1 });
    }
  });

  it('rests after a failed read, without stranding the reads already waiting', async () => {
    const [slow, later] = [author('resting-slow'), author('resting-later')];
    forgetAuthorImageHistory([slow, later]);
    history.failing = true;
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    const first = loadAuthorImageHistories([slow]);
    const joined = loadAuthorImageHistories([slow]);
    await expect(first).rejects.toThrow('history unavailable');
    await expect(joined).rejects.toThrow('history unavailable');

    history.failing = false;
    await expect(loadAuthorImageHistories([later])).rejects.toThrow('resting');
    await new Promise((resolve) => setImmediate(resolve));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('looks no further than its sample', async () => {
    const owner = author('prolific-history');
    forgetAuthorImageHistory([owner]);
    const { sampleSize } = MtnConfig.feed.recommendationQuality.imageFarm;
    const now = Date.now();
    await seed(
      Array.from({ length: sampleSize + 4 }, (_, index) => ({
        ...(index < sampleSize ? image('', owner) : text(prose(), owner)),
        createdAt: new Date(now - index * 60_000),
      })),
    );

    const result = await loadAuthorImageHistories([owner]);
    expect(result.get(owner)).toEqual({ sample: sampleSize, shortCaptionImages: sampleSize });
  });
});

describe('the signed-out popular page', () => {
  it('leaves junk out, refills from behind it and continues without repeating', async () => {
    const farm = await farmPosts();
    const [drawing] = await artistPosts();
    const [stuffed, broken, first, second, third, fourth] = await seed([
      text('look #one #two #three', author('stuffer')),
      text('Read more javascript:void(0)', author('scraper')),
      text(prose(), author('a')),
      text(prose(), author('b')),
      text(prose(), author('c')),
      text(prose(), author('d')),
    ]);
    pool = [farm[0], stuffed, broken, drawing, first, second, third, fourth];

    const one = await page(popularFeed, anonymous, 4);
    expect(ids(one)).toEqual([drawing, first, second, third]);
    expect(one.hasMore).toBe(true);

    const two = await page(popularFeed, anonymous, 4, one.nextCursor);
    expect(ids(two)).toEqual([fourth]);
    expect(two.hasMore).toBe(false);

    expect(
      Object.fromEntries(
        metrics
          .getSeries('feed_recommendation_rejected_total')
          .map((series) => [series.labels.reason, series.sum]),
      ),
    ).toEqual({ image_farm: 1, hashtag_stuffing: 1, broken_body: 1 });
  });

  it('never applies the judge’s import-only rules: it supplies no evidence for them', async () => {
    // At import the first is an empty post and the second confident spam.
    const kept = await seed([
      text('🫂', author('emoji')),
      text(
        'BUY NOW!!!!!!!!!! https://example.com/a https://example.com/b https://example.com/c',
        author('shouting'),
      ),
    ]);
    pool = kept;

    expect(ids(await page(popularFeed, anonymous, 5))).toEqual(kept);
  });

  it('keeps a cursor through a run of junk longer than one request reads', async () => {
    const farm = await seed(Array.from({ length: 20 }, () => image('', FARM)));
    const good = await seed([text(prose(), author('a')), text(prose(), author('b'))]);
    pool = [...farm, ...good];

    const served: string[] = [];
    let cursor: string | undefined;
    for (let request = 0; request < 3; request += 1) {
      const response = await page(popularFeed, anonymous, 2, cursor);
      served.push(...ids(response));
      cursor = response.nextCursor;
      if (!response.hasMore) break;
    }
    expect(served).toEqual(good);
  });

  it('reads no more than two windows for one page', async () => {
    pool = await seed(Array.from({ length: 20 }, () => image('', FARM)));

    const response = await page(popularFeed, anonymous, 2);
    expect(ids(response)).toEqual([]);
    expect(response.hasMore).toBe(true);
    expect(reads.made).toBe(2);
  });

  it('serves what it holds when the second window fails, and offers that window again', async () => {
    const junk = await seed(Array.from({ length: 8 }, () => image('', FARM)));
    const good = await seed(
      Array.from({ length: 3 }, (_, index) => text(prose(), author(`late-${index}`))),
    );
    // A page of four reads nine rows: one good one, then the farm.
    pool = [good[0], ...junk, good[1], good[2]];
    reads.failOn = 2;

    const one = await page(popularFeed, anonymous, 4);
    expect(ids(one)).toEqual([good[0]]);
    expect(one.hasMore).toBe(true);

    const two = await page(popularFeed, anonymous, 4, one.nextCursor);
    expect(ids(two)).toEqual([good[1], good[2]]);
  });

  it('fails the request when a window fails with nothing collected', async () => {
    pool = await seed(Array.from({ length: 12 }, () => image('', FARM)));
    reads.failOn = 2;

    await expect(page(popularFeed, anonymous, 4)).rejects.toThrow('statement timeout');
  });

  it('bounds one author and shows one copy of a repeated text', async () => {
    const prolific = await seed(Array.from({ length: 5 }, () => text(prose(), author('prolific'))));
    const copied =
      'the neighbourhood market moves to the old station square from the first saturday of next month';
    const [original, copy] = await seed([
      text(copied, author('first-copy')),
      text(`${copied} #market`, author('second-copy')),
    ]);
    const others = await seed(
      Array.from({ length: 4 }, (_, index) => text(prose(), author(`other-${index}`))),
    );
    pool = [...prolific, original, copy, ...others];

    const served = ids(await page(popularFeed, anonymous, 7));
    expect(served.filter((id) => prolific.includes(id))).toHaveLength(2);
    expect(served).toEqual(expect.arrayContaining(others));
    expect(served).toContain(original);
    expect(served).not.toContain(copy);
    expect(served).toHaveLength(7);
  });

  it('serves everything again with the kill switch off', async () => {
    const farm = await farmPosts();
    const [stuffed] = await seed([text('look #one #two #three', author('stuffer'))]);
    pool = [farm[0], farm[1], farm[2], farm[3], stuffed];
    quality.enabled = false;

    expect(ids(await page(popularFeed, anonymous, 5))).toEqual(pool);
  });

  it('keeps pictures whose account history cannot be read, and still applies the text rules', async () => {
    const farm = await farmPosts();
    const [stuffed] = await seed([text('look #one #two #three', author('stuffer'))]);
    pool = [farm[0], stuffed];
    history.failing = true;

    expect(ids(await page(popularFeed, anonymous, 5))).toEqual([farm[0]]);
    expect(
      metrics.getCounter('feed_recommendation_screen_unavailable_total', {
        reason: 'history_error',
        descriptor: 'for_you',
      }),
    ).toBe(1);
  });
});

describe('a signed-in reader', () => {
  const reader = (overrides: Partial<FeedEngineContext> = {}): FeedEngineContext => ({
    currentUserId: VIEWER,
    followingIds: [],
    ...overrides,
  });

  it('is screened for strangers', async () => {
    pool = [(await farmPosts())[0]];
    expect(ids(await page(popularFeed, reader(), 5))).toEqual([]);
  });

  it.each<[string, Partial<FeedEngineContext>]>([
    ['follows', { followingIds: [FARM] }],
    ['has in a subscribed list', { subscribedListMemberIds: [FARM] }],
    [
      'has engaged with',
      { userBehavior: { preferredAuthors: [{ authorId: FARM, weight: 0.01 }] } },
    ],
  ] as never)('sees an author they %s', async (_relationship, context) => {
    pool = [(await farmPosts())[0]];
    expect(ids(await page(popularFeed, reader(context), 5))).toEqual(pool);
  });

  it('does not choose an author by having viewed them', async () => {
    pool = [(await farmPosts())[0]];
    const context = reader({
      userBehavior: { preferredAuthors: [{ authorId: FARM, weight: 0 }] } as never,
    });
    expect(ids(await page(popularFeed, context, 5))).toEqual([]);
  });

  it('is not screened while their follow list cannot be read', async () => {
    pool = [(await farmPosts())[0]];

    const response = await page(popularFeed, reader({ socialGraphUnavailable: true }), 5);
    expect(ids(response)).toEqual(pool);
    expect(
      metrics.getCounter('feed_recommendation_screen_unavailable_total', {
        reason: 'social_graph',
        descriptor: 'for_you',
      }),
    ).toBeGreaterThan(0);
  });

  it('is untouched on a surface that does not recommend', async () => {
    pool = [(await farmPosts())[0]];
    const chosen: FeedDefinition = {
      ...popularFeed,
      execution: { neverBlank: true, popularFallback: 'pool' },
    };
    expect(ids(await page(chosen, reader(), 5))).toEqual(pool);
  });
});

describe('a scored discovery page', () => {
  async function explorePool(): Promise<{ good: string[]; junk: string[] }> {
    const farm = await farmPosts();
    const copied =
      'volunteers painted the long wall beside the canal with birds boats and a very large orange sun';
    const [original, copy, stuffed] = await seed([
      text(copied, author('first-copy')),
      text(copied, author('second-copy')),
      text('look #one #two #three', author('stuffer')),
    ]);
    const others = await seed(
      Array.from({ length: 4 }, (_, index) => text(prose(), author(`other-${index}`))),
    );
    pool = [farm[0], original, copy, stuffed, ...others];
    return { good: [original, ...others], junk: [farm[0], copy, stuffed] };
  }

  const servedIds = (response: SlicedFeedResponse): string[] =>
    response.slices.flatMap((slice) =>
      slice.items.map((item) => (item.post as unknown as { id: string }).id),
    );

  it('screens shells and collapses copies without a session', async () => {
    const { good } = await explorePool();
    expect(servedIds(await page(exploreFeed, anonymous, 10))).toEqual(good);
  });

  it('keeps a session page when a refill window fails, and reads that window later', async () => {
    const junk = await seed(Array.from({ length: 6 }, () => image('', FARM)));
    const good = await seed(
      Array.from({ length: 8 }, (_, index) => text(prose(), author(`session-${index}`))),
    );
    // The first window of ten holds too little to stop at, so a second is read.
    pool = [...junk, ...good];
    redis.isReady = true;
    reads.failOn = 2;

    const one = await page(exploreFeed, anonymous, 2);
    expect(reads.made).toBe(2);
    expect(servedIds(one)).toEqual(good.slice(0, 2));
    expect(one.nextCursor).toMatch(/^fs1:/);

    const served = servedIds(one);
    let cursor: string | undefined = one.nextCursor;
    while (cursor) {
      const response = await page(exploreFeed, anonymous, 2, cursor);
      served.push(...servedIds(response));
      cursor = response.hasMore ? response.nextCursor : undefined;
    }
    expect(served.sort()).toEqual([...good].sort());
  });

  it('fails a session page whose first window fails', async () => {
    await explorePool();
    redis.isReady = true;
    reads.failOn = 1;

    await expect(page(exploreFeed, anonymous, 2)).rejects.toMatchObject({
      code: 'FEED_SOURCE_UNAVAILABLE',
    });
  });

  it('pages a session through the whole pool once, never serving junk', async () => {
    const { good, junk } = await explorePool();
    redis.isReady = true;

    const served: string[] = [];
    let cursor: string | undefined;
    for (let request = 0; request < 5; request += 1) {
      const response = await page(exploreFeed, anonymous, 2, cursor);
      served.push(...servedIds(response));
      cursor = response.nextCursor;
      if (request === 0) {
        expect(servedIds(response)).toHaveLength(2);
        expect(cursor).toMatch(/^fs1:/);
      }
      if (!response.hasMore) break;
    }
    expect([...served].sort()).toEqual([...good].sort());
    for (const id of junk) expect(served).not.toContain(id);
  });
});

describe('what the screen records', () => {
  const store = config.quality as unknown as { store: 'off' | 'shadow' };

  afterEach(async () => {
    store.store = 'off';
    await getDb()
      .delete(accountQuality)
      .where(inArray(accountQuality.oxyUserId, [FARM, ARTIST]));
  });

  /** A page of strangers, and what the store held once its writers ran. */
  async function screened(mode: 'off' | 'shadow') {
    store.store = mode;
    accountNoteWriter.reset();
    postVerdictWriter.reset();
    const farm = await farmPosts();
    const [drawing] = await artistPosts();
    const [stuffed, good] = await seed([
      text('look #one #two #three', author('stuffer')),
      text(prose(), author('good')),
    ]);
    pool = [farm[0], drawing, stuffed, good];
    forgetAuthorImageHistory([FARM, ARTIST]);
    resetPostVerdictStore(pool);

    const served = ids(await page(popularFeed, anonymous, 4));
    await accountNoteWriter.flush();
    await postVerdictWriter.flush();

    const verdictRows = await getDb()
      .select({ postId: postQuality.postId, reason: postQuality.reason })
      .from(postQuality)
      .where(inArray(postQuality.postId, pool));
    const noteRows = await getDb()
      .select({ oxyUserId: accountQuality.oxyUserId, junk: accountQuality.junk })
      .from(accountQuality)
      .where(inArray(accountQuality.oxyUserId, [FARM, ARTIST]));
    return { served, expected: [drawing, good], farm: farm[0], stuffed, verdictRows, noteRows };
  }

  it('serves the same page and writes nothing with the store off', async () => {
    const { served, expected, verdictRows, noteRows } = await screened('off');
    expect(served).toEqual(expected);
    expect(verdictRows).toEqual([]);
    expect(noteRows).toEqual([]);
  });

  it('serves the same page in shadow, and keeps the rejected posts and the notes', async () => {
    const { served, expected, farm, stuffed, verdictRows, noteRows } = await screened('shadow');
    expect(served).toEqual(expected);
    expect(verdictRows).toHaveLength(2);
    expect(verdictRows).toEqual(
      expect.arrayContaining([
        { postId: farm, reason: 'image_farm' },
        { postId: stuffed, reason: 'hashtag_stuffing' },
      ]),
    );
    // The artist's seven originals reach the sample too; nothing weighs against them.
    expect(noteRows).toEqual(
      expect.arrayContaining([
        { oxyUserId: FARM, junk: 6 },
        { oxyUserId: ARTIST, junk: 0 },
      ]),
    );
  });
});

describe('a view is not a relationship', () => {
  it('learns no preferred author from a view, and one from a like', async () => {
    const post = await seedPost(scope, text(prose(), author('viewed')));

    await userPreferenceService.recordInteraction(VIEWER, post.id, 'view');
    expect((await loadUserBehavior(VIEWER))?.preferredAuthors).toEqual([]);

    await userPreferenceService.recordInteraction(VIEWER, post.id, 'like');
    const preferred = (await loadUserBehavior(VIEWER))?.preferredAuthors ?? [];
    expect(preferred).toEqual([expect.objectContaining({ authorId: author('viewed') })]);
    // The weight is accumulated in floating point (0.009999999996 has been seen),
    // so compare it to 0.01 within a tolerance rather than exactly.
    expect(preferred[0]?.weight).toBeCloseTo(0.01, 9);
  });

  it('keeps a stored zero-weight entry out of the affinity lane and the gate bypass', async () => {
    const owner = author('viewed');
    const post = await seedPost(scope, text(prose(), owner));
    const lane = (weight: number) =>
      gatherAffinityLane({
        viewerId: VIEWER,
        followingIds: [],
        seenPostIds: [],
        userBehavior: { preferredAuthors: [{ authorId: owner, weight }] },
        contentAffinityService: { getContentCandidates: async () => [] },
      });
    const bypasses = (weight: number) =>
      matchesViewerInterests(
        { ...post, createdAt: new Date(0) },
        {
          currentUserId: VIEWER,
          userBehavior: { preferredAuthors: [{ authorId: owner, weight }] } as never,
        },
        { strongTopicWeight: 1, freshnessGraceMs: 0 },
      );

    expect(await lane(0)).toEqual([]);
    expect((await lane(0.01)).map((candidate) => candidate.id)).toEqual([post.id]);
    expect(bypasses(0)).toBe(false);
    expect(bypasses(0.01)).toBe(true);
  });
});

describe('text quality in public originals', () => {
  const noisy = '🚀'.repeat(14) + ' win';
  it('distinguishes a one-off from repeated noise and exempts a reader’s own follows', async () => {
    const ids = await seed([
      text(noisy, FARM),
      text(noisy, ARTIST),
      ...Array.from({ length: 5 }, () => text(noisy, FARM)),
      ...Array.from({ length: 5 }, () => text(prose(), ARTIST)),
      text(prose(), FARM),
      text(prose(), ARTIST),
    ]);
    const input = await loadPostRecords(ids);
    const screened = await screenRecommendations(input, anonymous, 'for_you');
    expect(screened.rejected.size).toBe(0);
    expect(screened.weights.get(ids[0])).toBeLessThan(screened.weights.get(ids[1]) ?? 0);
    expect(screened.weights.get(ids[1])).toBe(0.75);
    expect(screened.weights.get(ids[12])).toBeLessThan(1);
    expect(screened.weights.has(ids[13])).toBe(false);
    const chosen = await screenRecommendations(
      input,
      { currentUserId: VIEWER, followingIds: [FARM, ARTIST] },
      'for_you',
    );
    expect(chosen.weights.size).toBe(0);
  });

  it('does not use private originals to penalize a public account or change score cursors', async () => {
    const ids = await seed([
      text(noisy, FARM),
      ...Array.from({ length: 6 }, () => ({
        ...text(noisy, FARM),
        visibility: PostVisibility.PRIVATE,
      })),
    ]);
    const input = await loadPostRecords([ids[0]]);
    const screened = await screenRecommendations(input, anonymous, 'for_you');
    expect(screened.weights.get(ids[0])).toBe(0.75);
    const [regular, next] = await seed([text(prose(), ARTIST), text(prose(), author('next-page'))]);
    pool = [ids[0], regular, next];
    const first = await page(popularFeed, anonymous, 2);
    expect(first.items.map((item) => (item as unknown as { id: string }).id)).toEqual([
      regular,
      ids[0],
    ]);
    const second = await page(popularFeed, anonymous, 2, first.nextCursor);
    expect(second.items.map((item) => (item as unknown as { id: string }).id)).toEqual([next]);
  });
});
