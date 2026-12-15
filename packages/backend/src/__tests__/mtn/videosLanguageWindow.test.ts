import { hasVideoReserve } from '../../mtn/feed/engine/videoReserve';
import { readerInterests } from '../../mtn/feed/recommendation/interests';
/**
 * The Videos lanes for a reader with a language (`videoLanguageWindow.ts`).
 *
 * Production answered `GET /feed/mtn?descriptor=videos` with `Accept-Language:
 * es` by a 503: the popular-videos scan grew with the language, reading every
 * Spanish post before the page. Two halves are pinned here: WHICH scan runs and
 * what happens when one runs out of budget, and that the bounded scan returns
 * the right rows. Which indexes serve it is the planner's choice on a database
 * this small, so no plan is asserted.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { MtnConfig, PostType, PostVisibility } from '@mention/shared-types';

const budget = vi.hoisted(() => ({
  exhausted: false,
  failure: null as 'statement' | 'assembly' | null,
  runs: 0,
  assemblies: 0,
  timedOutBudgets: new Set<number>(),
  durations: [] as number[],
}));

const inventoryRead = vi.hoisted(() => vi.fn());
vi.mock('../../utils/cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/cache')>();
  return {
    ...actual,
    createCache: (config: Parameters<typeof actual.createCache>[0]) => {
      const cache = actual.createCache(config);
      if (config.name === 'VideoLanguageInventory') {
        inventoryRead.mockImplementation(cache.getOrCompute.bind(cache));
        return { ...cache, getOrCompute: inventoryRead };
      }
      return cache;
    },
  };
});

vi.mock('../../utils/withStatementTimeout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/withStatementTimeout')>();
  return {
    ...actual,
    withStatementTimeout: vi.fn(
      async (ms: number, work: Parameters<typeof actual.withStatementTimeout>[1]) => {
        budget.runs += 1;
        budget.durations.push(ms);
        if (budget.failure === 'statement') throw new Error('affinity statement failed');
        // What Postgres raises when `statement_timeout` cancels the statement.
        if (budget.exhausted || budget.timedOutBudgets.has(ms))
          throw Object.assign(new Error('canceled'), { code: '57014' });
        return actual.withStatementTimeout(ms, work);
      },
    ),
  };
});

vi.mock('../../db/posts/postRepository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../db/posts/postRepository')>();
  return {
    ...actual,
    assemblePostRecords: async (...args: Parameters<typeof actual.assemblePostRecords>) => {
      budget.assemblies += 1;
      if (budget.failure === 'assembly') throw new Error('affinity record assembly failed');
      return actual.assemblePostRecords(...args);
    },
  };
});

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { postMedia } from '../../db/schema/postContent';
import { insertPostRecord } from '../../db/posts/postRepository';
import {
  popularVideosSource,
  videoAffinitySource,
  videosSource,
} from '../../mtn/feed/engine/sources/discoverySources';
import {
  forgetSlowVideoScans,
  videoWindowHint,
  scanChronologicalVideos,
  scanPopularVideos,
  scanVideoSupplement,
} from '../../mtn/feed/engine/sources/videoLanguageWindow';
import { ScoreCursor } from '../../mtn/feed/CursorBuilder';
import type { FeedEngineContext } from '../../mtn/feed/engine/types';
import { metrics } from '../../utils/metrics';

const OWNER = 'videos-language-window-owner';
const created: string[] = [];
/** Above the shared database's ordinary fixtures, so they are inside the window. */
const BASE = new Date('2097-01-01T00:00:00.000Z');
const at = (minutes: number) => new Date(BASE.getTime() + minutes * 60_000);
const LONG_ENOUGH = MtnConfig.videosFeed.minDurationSec + 5;

async function seed(
  language: string,
  minute: number,
  likes = 0,
  {
    author = OWNER,
    orientation = 'portrait',
    topics = [],
    tags = [],
    topicRefs = [],
    visibility = PostVisibility.PUBLIC,
  }: {
    author?: string;
    orientation?: 'portrait' | 'landscape';
    topics?: string[];
    tags?: string[];
    topicRefs?: Array<{ name: string; topicId: string }>;
    visibility?: PostVisibility;
  } = {},
): Promise<string> {
  const record = await insertPostRecord({
    oxyUserId: author,
    authorship: [{ oxyUserId: author, role: 'owner', status: 'accepted' }],
    type: PostType.VIDEO,
    visibility,
    status: 'published',
    createdAt: at(minute),
    hashtags: tags,
    postClassification: { languages: [language], topics, topicRefs },
    content: {
      variants: [{ source: 'author', tag: language, text: `clip ${minute}` }],
      media: [
        {
          id: `window-${minute}`,
          type: 'video',
          width: orientation === 'portrait' ? 720 : 1280,
          height: orientation === 'portrait' ? 1280 : 720,
          orientation,
          durationSec: LONG_ENOUGH,
        },
      ],
    },
  } as never);
  created.push(record.id);
  if (likes > 0) {
    await getDb().update(posts).set({ statsLikesCount: likes }).where(eq(posts.id, record.id));
  }
  return record.id;
}

const reader = (extra: Partial<FeedEngineContext> = {}) =>
  ({ viewerBaseLanguages: ['es'], seenPostIds: [], ...extra }) as FeedEngineContext;

/** This file's rows only: the database is shared with parallel suites. */
const mine = (ids: Array<{ id: string }>) =>
  ids.map((row) => row.id).filter((id) => created.includes(id));

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  budget.exhausted = false;
  budget.failure = null;
  budget.runs = 0;
  budget.assemblies = 0;
  budget.timedOutBudgets.clear();
  budget.durations.length = 0;
  forgetSlowVideoScans();
});

afterEach(async () => {
  if (created.length > 0) {
    await getDb().delete(posts).where(inArray(posts.id, created));
    created.length = 0;
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('which videos scan runs', () => {
  const rows = (count: number) => Array.from({ length: count }, (_, index) => index);
  const timeout = () => Promise.reject(Object.assign(new Error('canceled'), { code: '57014' }));

  it('reuses public language hints across readers but never shares arbitrary duration keys', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 3600_000);
    const db = getDb();
    const select = vi.spyOn(db, 'select');
    try {
      inventoryRead.mockClear();
      inventoryRead.mockResolvedValueOnce([
        ['video-es', ['es']],
        ['video-en', ['en']],
        [null, []],
      ]);
      const first = await videoWindowHint(reader({ seenPostIds: ['video-es'] }));
      const second = await videoWindowHint(reader({ viewerBaseLanguages: ['en'] }));
      expect(first.recheck).toBeDefined();
      expect(second.recheck).toBeDefined();
      expect(inventoryRead).toHaveBeenCalledTimes(1);
      expect(select.mock.calls.some(([fields]) => fields && 'translated' in fields)).toBe(false);
      await videoWindowHint(reader({ videoFilters: { minDurationSec: 123 } }));
      expect(select.mock.calls.some(([fields]) => fields && 'translated' in fields)).toBe(true);
      expect(inventoryRead).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
      select.mockRestore();
    }
  });

  it('serves a chronological page that the window fills without the unbounded scan', async () => {
    const exact = vi.fn(async () => rows(9));
    await expect(
      scanChronologicalVideos({ window: async () => rows(3), exact }, 3),
    ).resolves.toEqual(rows(3));
    expect(exact).not.toHaveBeenCalled();
  });

  it('runs the unbounded scan for an underfilled chronological window', async () => {
    const exact = vi.fn(async () => rows(2));
    await expect(
      scanChronologicalVideos({ window: async () => rows(1), exact }, 3),
    ).resolves.toEqual(rows(2));
    expect(budget.runs).toBe(1);
  });

  it('keeps the short chronological page when the unbounded scan runs out of budget', async () => {
    budget.exhausted = true;
    await expect(
      scanChronologicalVideos({ window: async () => rows(1), exact: timeout }, 3),
    ).resolves.toEqual(rows(1));
  });

  it('backs off only a slow speculative top-up, preserving thin windows and other filters', async () => {
    const exact = vi.fn(async () => rows(60));
    const head = { pageLimit: 20, key: 'es|portrait' };
    const scans = { window: async () => rows(30), exact };
    budget.timedOutBudgets.add(750);
    expect(await scanChronologicalVideos(scans, 60, head)).toEqual(rows(30));
    budget.timedOutBudgets.clear();
    expect(await scanChronologicalVideos(scans, 60, head)).toEqual(rows(30));
    expect(budget.runs).toBe(1);
    expect(await scanChronologicalVideos(scans, 60, { ...head, key: 'es|landscape' })).toEqual(
      rows(60),
    );
    expect(await scanChronologicalVideos({ window: async () => rows(5), exact }, 60, head)).toEqual(
      rows(60),
    );
    expect(await scanChronologicalVideos(scans, 60)).toEqual(rows(60));
    expect(exact).toHaveBeenCalledTimes(3);
  });

  it('adds no budget when an empty chronological window leaves nothing to serve', async () => {
    const exact = vi.fn(async () => rows(2));
    await scanChronologicalVideos({ window: async () => [], exact }, 3);
    expect(budget.runs).toBe(0);
  });

  it('keeps the all-time popular order for a scan that finishes', async () => {
    const window = vi.fn(async () => rows(1));
    await expect(
      scanPopularVideos({ window, exact: async () => rows(3) }, { key: 'en', continuation: false }),
    ).resolves.toEqual(rows(3));
    expect(window).not.toHaveBeenCalled();
  });

  it('ranks the window when the scan runs out of budget, and does not try it again', async () => {
    budget.exhausted = true;
    const scans = { window: vi.fn(async () => rows(2)), exact: vi.fn(async () => rows(9)) };
    await expect(scanPopularVideos(scans, { key: 'es', continuation: false })).resolves.toEqual(
      rows(2),
    );
    await expect(scanPopularVideos(scans, { key: 'es', continuation: true })).resolves.toEqual(
      rows(2),
    );
    expect(budget.runs).toBe(1);
    expect(scans.exact).not.toHaveBeenCalled();
  });

  it('ends the feed on an empty window after page one, and fails page one', async () => {
    budget.exhausted = true;
    const scans = { window: async () => [], exact: async () => rows(9) };
    await expect(scanPopularVideos(scans, { key: 'is', continuation: true })).resolves.toEqual([]);
    await expect(
      scanPopularVideos(scans, { key: 'is', continuation: false }),
    ).rejects.toMatchObject({ code: '57014' });
  });

  it('never hides a failure that is not a timeout', async () => {
    const broken = async () => {
      throw new Error('relation does not exist');
    };
    await expect(
      scanPopularVideos(
        { window: async () => rows(1), exact: broken },
        { key: 'x', continuation: false },
      ),
    ).rejects.toThrow('relation does not exist');
    await expect(
      scanChronologicalVideos({ window: async () => rows(1), exact: broken }, 3),
    ).rejects.toThrow('relation does not exist');
  });
});

describe('the videos sources for a reader with a language', () => {
  it('serves the readable videos newest first, without the seen ones', async () => {
    const older = await seed('es', 1);
    await seed('de', 2);
    const seen = await seed('es', 3);
    const newest = await seed('es', 4);

    const page = await videosSource.gather(reader({ seenPostIds: [seen] }), {}, 60);

    expect(mine(page)).toEqual([newest, older]);
  });

  it('avoids a deep scan for a diverse public ranking reserve but keeps pagination and author coverage', async () => {
    const expected = [];
    for (let i = 1; i <= 13; i++)
      expected.unshift(await seed('ca', i, 0, { author: 'creator-' + i }));
    const ctx = reader({ viewerBaseLanguages: ['ca'], pageLimit: 6 });
    const read = async (extra: Partial<FeedEngineContext>) =>
      mine(await videosSource.gather({ ...ctx, ...extra }, { includeTrending: true }, 18));
    expect(await read({})).toEqual(expected);
    expect(budget.runs).toBe(0);
    expect(await read({ paginationSession: true })).toEqual(expected);
    expect(budget.runs).toBe(1);
    expect(await read({ currentUserId: 'reader' })).toEqual(expected);
    expect(budget.runs).toBe(2);
    for (let i = 1; i <= 13; i++) await seed('eu', i + 20, 0);
    expect(await read({ viewerBaseLanguages: ['eu'] })).toHaveLength(13);
    expect(budget.runs).toBe(3);
  });

  it('includes an older engagement leader exactly once from the same readable set', async () => {
    const older = await seed('es', 1, 200);
    await seed('de', 2, 500);
    const recent = [];
    for (let i = 3; i < 10; i++) recent.unshift(await seed('es', i, 0));
    const page = await videosSource.gather(reader(), { includeTrending: true }, 6);
    expect(mine(page)).toEqual([...recent.slice(0, 5), older]);
    expect(budget.assemblies).toBe(1);
  });

  it('rechecks the media, language, privacy, seen and blocked authors of a shared window', async () => {
    const ok = await seed('es', 10, 1, { orientation: 'landscape' });
    const blocked = await seed('es', 11, 80, { author: 'excluded', orientation: 'landscape' });
    const seen = await seed('es', 12, 70, { orientation: 'landscape' });
    const removed = await seed('es', 13, 99, { orientation: 'landscape' });
    const changed = await seed('es', 14, 98, { orientation: 'landscape' });
    const hidden = await seed('es', 15, 97, { orientation: 'landscape' });
    const fetch = async (extra: Partial<FeedEngineContext> = {}) =>
      mine(
        await videosSource.gather(
          reader({ videoFilters: { orientation: 'landscape' }, ...extra }),
          { includeTrending: true },
          10,
        ),
      );
    expect(await fetch()).toContain(removed);
    await getDb().delete(postMedia).where(eq(postMedia.postId, removed));
    await getDb()
      .update(posts)
      .set({ classificationLanguages: ['en'] })
      .where(eq(posts.id, changed));
    await getDb()
      .update(posts)
      .set({ visibility: PostVisibility.FOLLOWERS_ONLY })
      .where(eq(posts.id, hidden));
    expect(await fetch({ excludedAuthorIds: ['excluded'], seenPostIds: [seen] })).toEqual([ok]);
    expect(await fetch()).toEqual([seen, blocked, ok]);
    expect(await fetch({ viewerBaseLanguages: ['en'] })).toEqual([changed]);
  });

  it('refills both top lists after a cached leading video and an older popular one cease to qualify', async () => {
    const old = await seed('ca', 1, 700);
    const popular = await seed('ca', 2, 800);
    const stale = await seed('ca', 3, 900);
    const recent = [];
    for (let i = 4; i <= 10; i++) recent.unshift(await seed('ca', i));
    const read = async () =>
      mine(
        await videosSource.gather(
          reader({
            viewerBaseLanguages: ['ca'],
            videoFilters: { orientation: 'portrait', minDurationSec: LONG_ENOUGH },
          }),
          { includeTrending: true },
          6,
        ),
      );
    expect(await read()).toEqual([...recent.slice(0, 4), stale, popular]);
    await getDb().delete(postMedia).where(eq(postMedia.postId, stale));
    await getDb()
      .update(postMedia)
      .set({ durationSec: LONG_ENOUGH - 1 })
      .where(eq(postMedia.postId, recent[0]));
    expect(await read()).toEqual([...recent.slice(1, 5), popular, old]);
  });

  it('picks up a declared topic before there is any viewing history', async () => {
    const topic = 'test-video-reader-interest';
    const post = await seed('es', 2, 0, { topics: [topic] });
    await seed('en', 3, 300, { topics: [topic] });
    const ctx = reader({ currentUserId: 'reader', interestTags: [topic] });
    ctx.readerInterests = readerInterests('videos', ctx);
    expect(mine(await videoAffinitySource.gather(ctx, {}, 10))).toEqual([post]);
  });

  it('assembles the combined video pool once, even when both scans find the same rows', async () => {
    const seen = await seed('es', 1, 150);
    const popular = await seed('es', 2, 100);
    const newest = await seed('es', 3, 0);
    const page = await videosSource.gather(
      reader({ seenPostIds: [seen] }),
      { includeTrending: true },
      60,
    );
    expect(mine(page)).toEqual([newest, popular]);
    expect(budget.assemblies).toBe(1);
  });

  it('keeps the engagement order when the scan finishes in budget', async () => {
    const quiet = await seed('es', 5, 1);
    const loud = await seed('es', 6, 9);
    await seed('de', 7, 20);

    const page = await popularVideosSource.gather(reader(), {}, 60);

    expect(mine(page)).toEqual([loud, quiet]);
  });

  it('answers from the recent window when the scan runs out of budget', async () => {
    const loud = await seed('es', 8, 9);
    const quiet = await seed('es', 9, 1);
    const german = await seed('de', 10, 20);
    const seen = await seed('es', 11, 30);
    budget.exhausted = true;

    const page = await popularVideosSource.gather(reader({ seenPostIds: [seen] }), {}, 60);

    expect(mine(page)).toEqual([loud, quiet]);
    expect(mine(page)).not.toContain(german);
    expect(page[0].engagementScore).toBeGreaterThan(page[1].engagementScore ?? 0);

    // The next page continues on the same engagement keyset.
    const cursor = ScoreCursor.build(page[0].engagementScore ?? 0, page[0].id, {
      asOf: at(60).getTime(),
      tiebreakAt: new Date(page[0].createdAt as Date).getTime(),
      excludeIds: [page[0].id],
      fromPopularFallback: true,
    });
    const next = await popularVideosSource.gather(reader({ seenPostIds: [seen], cursor }), {}, 60);
    expect(mine(next)).toEqual([quiet]);
  });
});

describe('the popular videos for a reader with no language', () => {
  // A client that sends no `Accept-Language` (the Android app) reads Clips signed out with no language predicate. Its exact scan
  // ran unbudgeted and, on a cold cache, into the pool's statement timeout: a 503 and an empty Clips (production, 2026-12-11).
  const anyone = (extra: Partial<FeedEngineContext> = {}) =>
    reader({ viewerBaseLanguages: [], ...extra });

  it('keeps chronology and backs off only a timed-out blend, then resumes the full scan', async () => {
    const recent = await seed('es', 1);
    const seen = await seed('es', 2);
    const ctx = anyone({ seenPostIds: [seen] });
    budget.timedOutBudgets.add(1000);
    const page = await videosSource.gather(ctx, { includeTrending: true }, 60);
    expect(mine(page)).toEqual([recent]);
    expect(budget.durations).toEqual([1000]);
    budget.timedOutBudgets.clear();

    // Other suites publish high-scoring videos concurrently. Test membership
    // of our own rows in each window independently of the global top two.
    const read = (reader: FeedEngineContext) =>
      scanVideoSupplement(reader, 'engaged', (tx, window) =>
        tx
          .select({ id: posts.id })
          .from(posts)
          .where(and(window, inArray(posts.id, created))),
      );
    expect(await read(ctx)).toEqual([{ id: recent }]);
    expect(await read(anyone({ videoFilters: { minDurationSec: LONG_ENOUGH + 5 } }))).toEqual([]);
    expect(budget.durations).toEqual([1000, 250, 1000]);

    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000);
    try {
      expect(await read(ctx)).toEqual([{ id: recent }]);
      expect(budget.durations.at(-1)).toBe(1000);
    } finally {
      clock.mockRestore();
    }
  });

  it('narrows only the supplemental topic query and still respects exclusions', async () => {
    const topic = 'video-affinity-after-timeout';
    const ok = await seed('es', 1, 1, { topics: [topic] });
    await seed('es', 2, 99, { topics: [topic], author: 'excluded' });
    const ctx = anyone({
      currentUserId: 'reader',
      interestTags: [topic],
      excludedAuthorIds: ['excluded'],
    });
    ctx.readerInterests = readerInterests('videos', ctx);
    budget.timedOutBudgets.add(750);
    expect(await videoAffinitySource.gather(ctx, {}, 10)).toEqual([]);
    budget.timedOutBudgets.clear();
    expect(mine(await videoAffinitySource.gather(ctx, {}, 10))).toEqual([ok]);
    await videosSource.gather(ctx, { includeTrending: true }, 6);
    expect(budget.durations).toEqual([750, 250, 1000]);
  });

  it('runs the scan under the budget and keeps the engagement order', async () => {
    const quiet = await seed('es', 12, 800);
    const loud = await seed('de', 13, 900);

    const page = await popularVideosSource.gather(anyone(), {}, 60);

    expect(mine(page)).toEqual([loud, quiet]);
    expect(budget.runs).toBe(1);
  });

  it('answers from the recent window when the scan runs out of budget', async () => {
    const quiet = await seed('es', 14, 800);
    const loud = await seed('de', 15, 900);
    const seen = await seed('fr', 16, 1000);
    budget.exhausted = true;

    const page = await popularVideosSource.gather(anyone({ seenPostIds: [seen] }), {}, 60);

    expect(mine(page)).toEqual([loud, quiet]);
    expect(budget.runs).toBe(1);
  });
});

describe('Videos and Clips topic candidates', () => {
  const topic = 'video-discovery-railways';
  const topicId = 'video-discovery-railways-registry';
  const preferred = reader({
    currentUserId: 'video-discovery-viewer',
    pageLimit: 6,
    userBehavior: {
      preferredTopics: [{ topic: ` #${topic.toUpperCase()} `, topicId, weight: 0.6 }],
    },
    videoFilters: { orientation: 'portrait' },
  });

  it('finds topic and hashtag matches beyond the recent cap while honoring visibility and seen state', async () => {
    const classified = await seed('es', 1, 0, { topics: [topic] });
    const tagged = await seed('es', 2, 0, { tags: [topic] });
    const registry = await seed('es', 3, 0, {
      topicRefs: [{ name: 'canonical-video-discovery-railways', topicId }],
    });
    const seen = await seed('es', 4, 0, { topics: [topic] });
    await seed('de', 5, 0, { topics: [topic] });
    await seed('es', 6, 0, { topics: [topic], orientation: 'landscape' });
    await seed('es', 7, 0, { topics: [topic], author: 'blocked-affinity-author' });
    await seed('es', 8, 0, { topics: [topic], visibility: PostVisibility.PRIVATE });
    const older = await seed('es', 9);
    const newer = await seed('es', 10);
    const ctx = {
      ...preferred,
      excludedAuthorIds: ['blocked-affinity-author'],
      seenPostIds: [seen],
    };

    expect(mine(await videosSource.gather(ctx, {}, 2))).toEqual([newer, older]);
    expect(mine(await videoAffinitySource.gather(ctx, {}, 10))).toEqual([
      registry,
      tagged,
      classified,
    ]);
    expect(
      mine(await videoAffinitySource.gather({ ...ctx, seenPostIds: [seen, registry] }, {}, 10)),
    ).toEqual([tagged, classified]);
  });

  it('skips the topic scan for anonymous viewers, weak affinities, small pages and contextual Watch', async () => {
    for (const ctx of [
      { ...preferred, currentUserId: undefined },
      {
        ...preferred,
        userBehavior: { preferredTopics: [{ topic, weight: 0.1 }] },
      },
      { ...preferred, videoFilters: { orientation: 'landscape' as const, relatedTo: 'watch-id' } },
      { ...preferred, pageLimit: 1 },
    ]) {
      await expect(videoAffinitySource.gather(ctx, {}, 10)).resolves.toEqual([]);
    }
    expect(budget.runs).toBe(0);
  });

  it('lets the regular pool serve a page when the optional topic scan times out', async () => {
    budget.exhausted = true;
    await expect(videoAffinitySource.gather(preferred, {}, 10)).resolves.toEqual([]);
    expect(budget.runs).toBe(1);
  });

  it.each(['statement', 'assembly'] as const)(
    'keeps the chronological source available when affinity %s fails',
    async (failure) => {
      const post = await seed('es', 1, 0, { topics: [topic] });
      const labels = { descriptor: 'videos', source: 'videoAffinity' };
      const previousFailures = metrics.getCounter('feed_source_failed_total', labels);
      budget.failure = failure;
      await expect(videoAffinitySource.gather(preferred, {}, 10)).resolves.toEqual([]);
      expect(metrics.getCounter('feed_source_failed_total', labels)).toBe(previousFailures + 1);

      budget.failure = null;
      expect(mine(await videosSource.gather(preferred, {}, 1))).toEqual([post]);
    },
  );
});

describe('Watch contextual video candidates', () => {
  const rail = { orientation: 'landscape', topics: ['railways'], tags: ['modeltrains'] } as const;
  const railwayVideo = {
    orientation: rail.orientation,
    topics: [...rail.topics],
    tags: [...rail.tags],
  };

  it('finds older related videos beyond the recent list and fills with readable landscape videos', async () => {
    const related = await seed('es', 1, 0, { ...railwayVideo, author: 'watch-related-author' });
    const anchor = await seed('es', 2, 0, railwayVideo);
    const sameAuthor = await seed('es', 3, 0, { orientation: 'landscape' });
    const recent = await seed('es', 4, 0, {
      orientation: 'landscape',
      author: 'watch-generic-author',
    });
    await seed('de', 5, 0, railwayVideo);
    await seed('es', 6, 0, { ...railwayVideo, orientation: 'portrait' });
    await seed('es', 7, 0, { ...railwayVideo, author: 'watch-excluded-author' });

    const page = await videosSource.gather(
      reader({
        videoFilters: { orientation: 'landscape', relatedTo: anchor },
        excludedAuthorIds: ['watch-excluded-author'],
      }),
      {},
      3,
    );

    expect(mine(page)).toEqual([related, sameAuthor, recent]);
    expect(page.map((post) => post._watchRelatedness)).toEqual([5, 1, 0]);
  });

  it('still ranks eligible landscape videos when the larger window times out', async () => {
    const related = await seed('es', 0, 0, { ...railwayVideo, author: 'watch-fallback-related' });
    const anchor = await seed('es', 1, 0, railwayVideo);
    const recent = await seed('es', 2, 0, { orientation: 'landscape' });
    await seed('de', 3, 0, railwayVideo);
    await seed('es', 4);
    const seen = await seed('es', 5, 0, railwayVideo);
    await seed('es', 6, 0, { ...railwayVideo, author: 'watch-fallback-excluded' });
    const newest = await seed('es', 7, 0, {
      orientation: 'landscape',
      author: 'watch-fallback-unrelated',
    });
    budget.timedOutBudgets.add(2_000);

    const page = await videosSource.gather(
      reader({
        videoFilters: { orientation: 'landscape', relatedTo: anchor },
        seenPostIds: [seen],
        excludedAuthorIds: ['watch-fallback-excluded'],
      }),
      {},
      4,
    );

    expect(mine(page)).toEqual([related, recent, newest]);
    expect(page.map((post) => post._watchRelatedness)).toEqual([5, 1, 0]);
    // The timed-out window, its smaller fallback, and the budgeted deep match.
    expect(budget.runs).toBe(3);
  });
});

it('requires both extra candidates and independent authors before skipping a video refill', () => {
  const author = { oxyUserId: 'one' };
  const other = { oxyUserId: 'two' };
  expect(hasVideoReserve([author, other], 2)).toBe(false);
  expect(hasVideoReserve([author, author, {}], 2)).toBe(false);
  expect(hasVideoReserve([author, other, author], 2)).toBe(true);
});
