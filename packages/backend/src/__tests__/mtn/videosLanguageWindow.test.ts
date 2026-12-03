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
import { eq, inArray } from 'drizzle-orm';
import { MtnConfig, PostType, PostVisibility } from '@mention/shared-types';

const budget = vi.hoisted(() => ({
  exhausted: false,
  runs: 0,
  timedOutBudgets: new Set<number>(),
}));

vi.mock('../../utils/withStatementTimeout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/withStatementTimeout')>();
  return {
    ...actual,
    withStatementTimeout: vi.fn(
      async (ms: number, work: Parameters<typeof actual.withStatementTimeout>[1]) => {
        budget.runs += 1;
        // What Postgres raises when `statement_timeout` cancels the statement.
        if (budget.exhausted || budget.timedOutBudgets.has(ms))
          throw Object.assign(new Error('canceled'), { code: '57014' });
        return actual.withStatementTimeout(ms, work);
      },
    ),
  };
});

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { insertPostRecord } from '../../db/posts/postRepository';
import { popularVideosSource, videosSource } from '../../mtn/feed/engine/sources/discoverySources';
import {
  forgetSlowVideoScans,
  scanChronologicalVideos,
  scanPopularVideos,
} from '../../mtn/feed/engine/sources/videoLanguageWindow';
import { ScoreCursor } from '../../mtn/feed/CursorBuilder';
import type { FeedEngineContext } from '../../mtn/feed/engine/types';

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
  }: {
    author?: string;
    orientation?: 'portrait' | 'landscape';
    topics?: string[];
    tags?: string[];
  } = {},
): Promise<string> {
  const record = await insertPostRecord({
    oxyUserId: author,
    authorship: [{ oxyUserId: author, role: 'owner', status: 'accepted' }],
    type: PostType.VIDEO,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    createdAt: at(minute),
    hashtags: tags,
    postClassification: { languages: [language], topics },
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
  budget.runs = 0;
  budget.timedOutBudgets.clear();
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
    expect(budget.runs).toBe(2);
  });
});
