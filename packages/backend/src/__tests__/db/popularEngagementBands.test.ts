/**
 * The banded read returns EXACTLY what the single query returns.
 *
 * `selectPostsByEngagementRank` (`db/posts/engagementRankScan.ts`) reads the
 * popular order either as one query over `posts` (no lane on the side table)
 * or as three runs, positive ranks from `post_engagement_ranks`, rank 0 from
 * `posts`, negative ranks from `post_engagement_ranks` (on). This file runs both
 * over the same rows and compares the ids in order, at every limit and through
 * every page of a keyset walk, and then does the same for every source that
 * reads through it.
 *
 * The fixture is built to make a wrong concatenation observable:
 *
 *  - TIES at every level: equal rank with different `created_at`, and equal
 *    rank AND `created_at` (split only by id), at a positive, a zero and a
 *    negative rank, so each tiebreak key does visible work in each run;
 *  - the run BOUNDARIES: the smallest positive ranks (0.5 from one federated
 *    repost, 1, 2, 2.5 from one native repost), the zero mass, and negative
 *    ranks (counters are floored on write; the fixture writes them anyway);
 *  - the partial set's EDGES: high-ranked posts that are not public, not
 *    published, a collapsed crosspost, a repost and a reply, so a run that read
 *    the side table without re-checking `posts` would let them in;
 *  - STALE side rows the read itself must ignore: a row for a post that is no
 *    longer public, and an orphan whose post is gone (a row with the wrong rank
 *    is `backfillPostEngagementRanks` `MODE=verify`'s to repair, and
 *    `postEngagementRanks.test.ts` covers it);
 *  - TRANSITIONS: posts whose rank went to 0 and back, and whose visibility
 *    did, through the triggers.
 *
 * Other suites write posts into the same database concurrently, so every
 * comparison is restricted to this file's ids; the two modes run back to back
 * over the same rows.
 */

import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import type { MediaItem } from '@mention/shared-types';
import { PostType, PostVisibility } from '@mention/shared-types';
import { TransactionRollbackError, and, eq, inArray, sql, type SQL } from 'drizzle-orm';

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import {
  type EngagementRankLane,
  type EngagementRankScan,
  forgetPositiveRuns,
  selectPostIdsByEngagementRank,
  selectRecentEngagedRoots,
  selectPostsByEngagementRank,
  setEngagementRankTableLanesForTests,
} from '../../db/posts/engagementRankScan';
import { postEngagementRanks, posts } from '../../db/schema/posts';
import {
  popularMediaSource,
  popularSource,
  popularVideosSource,
} from '../../mtn/feed/engine/sources/discoverySources';
import { topRepliesSource } from '../../mtn/feed/engine/sources/socialSources';
import type { FeedEngineContext } from '../../mtn/feed/engine/types';
import {
  setVideoTailModelForTests,
  videoContinuationReadsSingle,
} from '../../mtn/feed/engine/sources/videoLanguageWindow';
import { gatherTrendingLane } from '../../mtn/feed/feeds/forYouCandidateSources';
import { ScoreCursor } from '../../mtn/feed/CursorBuilder';
import { FeedQueryBuilder } from '../../utils/feedQueryBuilder';
import { withStatementTimeout } from '../../utils/withStatementTimeout';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';
import { sameMillisecondIds } from '../helpers/tiedIds';

const scope = postScope('engagement-bands');

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR);

const PORTRAIT_VIDEO: MediaItem = {
  id: 'engagement-bands-video',
  type: 'video',
  width: 1080,
  height: 1920,
  durationSec: 30,
  orientation: 'portrait',
};

interface Counters {
  likes?: number;
  reposts?: number;
  federatedReposts?: number;
  comments?: number;
}

const mine: string[] = [];
/** The one video post with a positive rank, so the video positive run is short. */
let positiveVideoId = '';
const orphanId = '019fb000-0000-7000-8000-00000000beef';

async function create(
  counters: Counters,
  createdAt: Date,
  overrides: Parameters<typeof seedPost>[1] = {},
): Promise<string> {
  const record = await seedPost(scope, { createdAt, ...overrides });
  mine.push(record.id);
  await setCounters(record.id, counters);
  return record.id;
}

/** Through an UPDATE, as the engagement write path does, so the triggers run. */
async function setCounters(id: string, counters: Counters): Promise<void> {
  await getDb()
    .update(posts)
    .set({
      statsLikesCount: counters.likes ?? 0,
      statsRepostsCount: counters.reposts ?? 0,
      statsFederatedRepostsCount: counters.federatedReposts ?? 0,
      statsCommentsCount: counters.comments ?? 0,
    })
    .where(eq(posts.id, id));
}

/** Every lane, so 'on' proves the banded read for lanes production has not switched on yet. */
const ALL_LANES: EngagementRankLane[] = [
  'popular',
  'popularMedia',
  'popularVideos',
  'trending',
  'topReplies',
];

async function withFlag<T>(value: 'on' | 'off', run: () => Promise<T>): Promise<T> {
  setEngagementRankTableLanesForTests(value === 'on' ? ALL_LANES : []);
  try {
    return await run();
  } finally {
    setEngagementRankTableLanesForTests(null);
  }
}

/** Both modes over the same rows, restricted to this file's ids. */
async function bothModes(run: () => Promise<{ id: string }[]>): Promise<[string[], string[]]> {
  const keep = (rows: { id: string }[]) =>
    rows.map((row) => row.id).filter((id) => mine.includes(id));
  const single = keep(await withFlag('off', run));
  const banded = keep(await withFlag('on', run));
  return [single, banded];
}

const scoped = (extra?: SQL): SQL =>
  and(
    eq(posts.visibility, 'public'),
    eq(posts.status, 'published'),
    inArray(posts.id, mine),
    extra,
  ) as SQL;

beforeAll(async () => {
  await connectPostgres();

  // Positive run: ties on rank (12) split by created_at, and a same-millisecond
  // pair split only by id.
  const [tieLow, tieHigh] = sameMillisecondIds(2);
  await create({ likes: 12 }, at(1), { id: tieLow });
  await create({ likes: 12 }, at(1), { id: tieHigh });
  await create({ likes: 12 }, at(30));
  await create({ likes: 4, comments: 4 }, at(2)); // 12 as well, from two counters
  await create({ likes: 5 }, at(3));
  await create({ reposts: 1 }, at(4)); // 2.5: a native repost
  await create({ comments: 1 }, at(5)); // 2
  await create({ likes: 1 }, at(6)); // 1
  await create({ likes: 1 }, at(6.5));
  await create({ reposts: 1, federatedReposts: 1 }, at(7)); // 0.5: the smallest positive
  await create({ likes: 3 }, at(24 * 10)); // outside 7 days
  await create({ likes: 40 }, at(24 * 40)); // outside 30 days

  // The zero run: ties on created_at and on both keys.
  const [zeroLow, zeroHigh] = sameMillisecondIds(2);
  await create({}, at(1.5), { id: zeroLow });
  await create({}, at(1.5), { id: zeroHigh });
  await create({}, at(2.5));
  await create({}, at(24 * 12));
  await create({ reposts: 2, federatedReposts: 4 }, at(8)); // floored native term: still 2 > 0
  await create({ likes: 0, comments: 0 }, at(24 * 50));

  // The negative run (the write path floors at 0; nothing else does).
  const [negLow, negHigh] = sameMillisecondIds(2);
  await create({ likes: -2 }, at(9), { id: negLow });
  await create({ likes: -2 }, at(9), { id: negHigh });
  await create({ likes: -1, comments: -1 }, at(10)); // -3

  // Media for the video / image fallbacks, across the runs.
  const video = {
    type: PostType.VIDEO,
    content: { variants: [{ source: 'author' as const, text: 'clip' }], media: [PORTRAIT_VIDEO] },
  };
  positiveVideoId = await create({ likes: 6 }, at(2), video);
  await create({}, at(3), video);
  await create({ likes: -1 }, at(4), video);
  await create({ comments: 3 }, at(2), { type: PostType.IMAGE });
  await create({}, at(5), { type: PostType.IMAGE });

  // Edges: ranked high, but not servable to a popular scan.
  await create({ likes: 100 }, at(1), { visibility: PostVisibility.FOLLOWERS_ONLY });
  await create({ likes: 100 }, at(1), { status: 'draft' });
  const collapsed = await create({ likes: 100 }, at(1));
  await getDb().update(posts).set({ crosspostCollapsed: true }).where(eq(posts.id, collapsed));
  const target = mine[0];
  await create({ likes: 100 }, at(1), { type: PostType.REPOST, boostOf: target });
  const parent = mine[1];
  await create({ likes: 7 }, at(2), { parentPostId: parent });
  await create({ likes: 7 }, at(3), { parentPostId: parent });
  await create({}, at(4), { parentPostId: parent });

  // Transitions through the triggers.
  const toZero = await create({ likes: 3 }, at(11));
  await setCounters(toZero, {});
  const backAgain = await create({ likes: 3 }, at(12));
  await setCounters(backAgain, {});
  await setCounters(backAgain, { likes: 8 });
  const hidden = await create({ likes: 9 }, at(13));
  await getDb()
    .update(posts)
    .set({ visibility: PostVisibility.FOLLOWERS_ONLY })
    .where(eq(posts.id, hidden));
  const shown = await create({ likes: 9 }, at(14));
  await getDb()
    .update(posts)
    .set({ visibility: PostVisibility.FOLLOWERS_ONLY })
    .where(eq(posts.id, shown));
  await getDb().update(posts).set({ visibility: PostVisibility.PUBLIC }).where(eq(posts.id, shown));

  // Languages, through the triggers: every rank shape above lands in several
  // language sets, including NULL arrays and a post readable in Spanish only
  // through a translation, so the reader-language prefilter has rows to keep and
  // rows to reject in every run.
  const LANGUAGE_SETS = [
    { classificationLanguages: ['es'], translatedLanguages: null },
    { classificationLanguages: ['en'], translatedLanguages: null },
    { classificationLanguages: [], translatedLanguages: null },
    { classificationLanguages: ['de'], translatedLanguages: ['es', 'fr', 'ca'] },
    { classificationLanguages: null, translatedLanguages: null },
    { classificationLanguages: ['es', 'en'], translatedLanguages: [] },
  ];
  for (const [index, id] of mine.entries()) {
    await getDb()
      .update(posts)
      .set(LANGUAGE_SETS[index % LANGUAGE_SETS.length])
      .where(eq(posts.id, id));
  }

  // Stale rows, as an unlocked backfill batch can leave them: a post that is no
  // longer public, and a post that does not exist.
  await getDb()
    .insert(postEngagementRanks)
    .values([
      { postId: hidden, engagementRank: 9, createdAt: at(13), isReply: false, languages: ['es'] },
      { postId: orphanId, engagementRank: 50, createdAt: at(1), isReply: false, languages: ['es'] },
    ])
    .onConflictDoNothing();
});

afterAll(async () => {
  // The stale rows belong to posts the delete trigger does not consider listed.
  await getDb()
    .delete(postEngagementRanks)
    .where(inArray(postEngagementRanks.postId, [...mine, orphanId]));
  await clearPostScope(scope);
  await closePostgres();
});

/**
 * A walk in pages of one is ~2 x 60 sequential statements, and a sweep over
 * every limit is as many: well under a second alone, but it took 8 s once in a
 * full parallel run against the shared database. The bound is generous on
 * purpose; a hang still fails.
 */
const WALK_TIMEOUT_MS = 60_000;

const WINDOWS = [
  { name: 'unbounded', window: {} },
  { name: '7 days', window: { since: at(24 * 7) } },
  { name: '30 days, frozen ceiling', window: { since: at(24 * 30), until: at(1.2) } },
] as const;

/** The options the banded read applies inside its index, alone and together. */
const PREFILTERS: ReadonlyArray<{ name: string; isReply?: boolean; languages?: string[] }> = [
  { name: 'no prefilter' },
  { name: 'roots', isReply: false },
  { name: 'replies', isReply: true },
  { name: 'Spanish readers', languages: ['es'] },
  { name: 'roots for Spanish or French readers', isReply: false, languages: ['es', 'fr'] },
];

describe('selectPostsByEngagementRank: banded equals single', () => {
  for (const { name, window } of WINDOWS) {
    for (const tiebreak of ['createdAt', 'id'] as const) {
      for (const prefilter of PREFILTERS) {
        it(
          `${name}, ${tiebreak} tiebreak, ${prefilter.name}, at every limit`,
          async () => {
            const total = mine.length + 2;
            for (let limit = 1; limit <= total; limit += 1) {
              const scan: EngagementRankScan = {
                lane: 'popular',
                where: scoped(),
                window,
                tiebreak,
                limit,
                isReply: prefilter.isReply,
                languages: prefilter.languages,
              };
              const [single, banded] = await bothModes(() => selectPostsByEngagementRank(scan));
              expect(banded).toEqual(single);
            }
          },
          WALK_TIMEOUT_MS,
        );
      }
    }

    it(`${name}: the score each row carries is the same`, async () => {
      const scan: EngagementRankScan = {
        lane: 'popular',
        where: scoped(),
        window,
        tiebreak: 'createdAt',
        limit: 500,
      };
      const single = await withFlag('off', () => selectPostsByEngagementRank(scan));
      const banded = await withFlag('on', () => selectPostsByEngagementRank(scan));
      expect(banded.map((row) => [row.id, row.engagementScore])).toEqual(
        single.map((row) => [row.id, row.engagementScore]),
      );
    });

    for (const pageSize of [1, 2, 3, 5]) {
      it(
        `${name}: a keyset walk in pages of ${pageSize}`,
        async () => {
          const walk = async (): Promise<{ id: string }[]> => {
            const served: { id: string }[] = [];
            let after: EngagementRankScan['after'];
            for (let page = 0; page < 200; page += 1) {
              const rows = await selectPostsByEngagementRank({
                lane: 'popular',
                where: scoped(),
                window,
                tiebreak: 'createdAt',
                after,
                limit: pageSize,
              });
              served.push(...rows);
              if (rows.length < pageSize) break;
              const last = rows[rows.length - 1];
              after = { score: last.engagementScore, createdAt: last.createdAt, id: last.id };
            }
            return served;
          };
          const [single, banded] = await bothModes(walk);
          expect(banded).toEqual(single);
          // And the walk is the one-shot order: nothing skipped, nothing repeated.
          const [whole] = await bothModes(() =>
            selectPostsByEngagementRank({
              lane: 'popular',
              where: scoped(),
              window,
              tiebreak: 'createdAt',
              limit: 500,
            }),
          );
          expect(single).toEqual(whole);
        },
        WALK_TIMEOUT_MS,
      );
    }
  }

  it('reads every run: positive, zero and negative ranks all appear, in that order', async () => {
    const rows = await withFlag('on', () =>
      selectPostsByEngagementRank({
        lane: 'popular',
        where: scoped(),
        tiebreak: 'createdAt',
        limit: 500,
      }),
    );
    const signs = rows.map((row) => Math.sign(row.engagementScore));
    expect(signs).toContain(1);
    expect(signs).toContain(0);
    expect(signs).toContain(-1);
    expect([...signs].sort((a, b) => b - a)).toEqual(signs);
  });

  it('ignores stale side rows: a post no longer public, an orphan', async () => {
    const [{ stale }] = await getDb().execute<{ stale: number }>(sql`
      select count(*)::int as stale from post_engagement_ranks r
      left join posts p on p.id = r.post_id
      where r.post_id = any(${sql.param([...mine, orphanId])}::text[])
        and (p.id is null or p.visibility <> 'public')
    `);
    expect(stale).toBe(2);
    const ids = await withFlag('on', () =>
      selectPostIdsByEngagementRank({
        lane: 'popular',
        where: and(eq(posts.visibility, 'public'), eq(posts.status, 'published')) as SQL,
        window: { since: at(2) },
        tiebreak: 'createdAt',
        limit: 10_000,
      }),
    );
    expect(ids.map((row) => row.id)).not.toContain(orphanId);
  });
});

describe('every source that reads through it: banded equals single', () => {
  const ctx = {} as FeedEngineContext;
  const spanish = { viewerBaseLanguages: ['es'] } as FeedEngineContext;

  it('popular, for a Spanish reader', async () => {
    const [single, banded] = await bothModes(() => popularSource.gather(spanish, {}, 500));
    expect(single.length).toBeGreaterThan(0);
    expect(banded).toEqual(single);
  });

  it('popularVideos and popularMedia, for a Spanish reader', async () => {
    for (const source of [popularVideosSource, popularMediaSource]) {
      const [single, banded] = await bothModes(() => source.gather(spanish, {}, 500));
      expect(banded).toEqual(single);
    }
  });

  it('the For You trending lane, for a Spanish reader', async () => {
    const [single, banded] = await bothModes(() =>
      gatherTrendingLane({
        viewerId: scope.user('viewer'),
        followingIds: [],
        seenPostIds: [],
        rankingAsOf: NOW,
        viewerLanguages: ['es'],
      }),
    );
    expect(single.length).toBeGreaterThan(0);
    expect(banded).toEqual(single);
  });

  it('popular', async () => {
    const [single, banded] = await bothModes(() => popularSource.gather(ctx, {}, 500));
    expect(single.length).toBeGreaterThan(0);
    expect(banded).toEqual(single);
  });

  it('popular, continued from a fallback cursor at each run', async () => {
    const page = await withFlag('off', () => popularSource.gather(ctx, {}, 500));
    const anchors = page.filter((post) => mine.includes(post.id));
    expect(anchors.length).toBeGreaterThan(3);
    for (const anchor of anchors) {
      const cursor = ScoreCursor.build(anchor.engagementScore ?? 0, anchor.id, {
        asOf: NOW,
        tiebreakAt: new Date(anchor.createdAt).getTime(),
        fromPopularFallback: true,
      });
      const [single, banded] = await bothModes(() =>
        popularSource.gather({ cursor } as FeedEngineContext, {}, 500),
      );
      expect(banded).toEqual(single);
    }
  });

  it('popularVideos', async () => {
    const [single, banded] = await bothModes(() => popularVideosSource.gather(ctx, {}, 500));
    expect(single.length).toBeGreaterThan(0);
    expect(banded).toEqual(single);
  });

  it('popularMedia', async () => {
    const [single, banded] = await bothModes(() => popularMediaSource.gather(ctx, {}, 500));
    expect(single.length).toBeGreaterThan(0);
    expect(banded).toEqual(single);
  });

  it('the For You trending lane', async () => {
    for (const candidateLimit of [undefined, 3, 500]) {
      const [single, banded] = await bothModes(() =>
        gatherTrendingLane({
          viewerId: scope.user('viewer'),
          followingIds: [],
          seenPostIds: [],
          rankingAsOf: NOW,
          candidateLimit,
        }),
      );
      expect(single.length).toBeGreaterThan(0);
      expect(banded).toEqual(single);
    }
  });

  it('topReplies', async () => {
    const [single, banded] = await bothModes(() => topRepliesSource.gather(ctx, {}, 500));
    expect(single.length).toBeGreaterThan(0);
    expect(banded).toEqual(single);
  });
});

describe('recent localized Trending', () => {
  for (const language of ['es', 'ca'])
    it('reads recent Trending from rank keys on the first attempt in ' + language, async () => {
      await getDb()
        .transaction(
          async (tx) => {
            const scan = {
              lane: 'trending' as const,
              db: tx,
              oneSnapshot: true as const,
              where: scoped(),
              isReply: false,
              languages: [language],
              window: { since: at(72), until: at(0) },
              tiebreak: 'createdAt' as const,
              limit: 500,
              costKey: 'cold-' + language,
            };
            const expected = await selectPostsByEngagementRank({ ...scan, readSingle: true });
            expect(expected.length).toBeGreaterThan(0);
            const first = await selectPostsByEngagementRank(scan);
            expect(first.map((row) => row.id)).toEqual(expected.map((row) => row.id));
            const top = expected[0];
            expect(top.engagementScore).toBeGreaterThan(0);
            // A missing side row in this rolled-back fixture distinguishes the
            // indexed read from a wide probe even when their answers agree.
            await tx.delete(postEngagementRanks).where(eq(postEngagementRanks.postId, top.id));
            const page = await selectPostsByEngagementRank({
              ...scan,
              limit: 1,
              costKey: 'unseen-' + language,
            });
            expect(page[0]?.id).toBe(expected[1]?.id);
            tx.rollback();
          },
          { isolationLevel: 'repeatable read' },
        )
        .catch((error: unknown) => {
          if (!(error instanceof TransactionRollbackError)) throw error;
        });
    });

  it('orders recent engaged roots by time after applying Spanish and Catalan eligibility', async () => {
    for (const language of ['es', 'ca']) {
      const scan = {
        languages: [language],
        where: scoped(),
        limit: 500,
        window: { since: at(72), until: at(0) },
      };
      const expected = (
        await selectPostsByEngagementRank({
          ...scan,
          readSingle: true,
          lane: 'trending',
          isReply: false,
          tiebreak: 'createdAt',
        })
      )
        .filter((row) => row.engagementScore > 0)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
      expect(expected.length).toBeGreaterThan(0);
      for (const limit of [1, 500]) {
        const rows = await selectRecentEngagedRoots({ ...scan, limit });
        expect(rows.map((row) => row.id)).toEqual(expected.slice(0, limit).map((row) => row.id));
      }
    }
  });
});

describe('the video lane: a positive run that comes back short', () => {
  /** The video lane's predicate (its default filters), over this file's posts. */
  const videoScan = (limit: number): EngagementRankScan => ({
    lane: 'popularVideos',
    where: scoped(FeedQueryBuilder.buildVideosQuery([])),
    hasVideo: true,
    tiebreak: 'createdAt',
    limit,
  });
  const ONE_SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
  /** As `scanPopularVideos` runs it: in a REPEATABLE READ transaction, appending the later runs. */
  const inOneSnapshot = (scan: EngagementRankScan) =>
    withStatementTimeout(
      5_000,
      (tx) => selectPostsByEngagementRank({ ...scan, db: tx, oneSnapshot: true }),
      ONE_SNAPSHOT,
    );

  afterAll(() => forgetPositiveRuns());

  it(
    'in one REPEATABLE READ snapshot, reading only the runs after it: at every limit, every prefilter',
    async () => {
      for (const prefilter of PREFILTERS) {
        for (let limit = 1; limit <= 6; limit += 1) {
          const scan = {
            ...videoScan(limit),
            isReply: prefilter.isReply,
            languages: prefilter.languages,
          };
          const single = await withFlag('off', () => selectPostsByEngagementRank(scan));
          const banded = await withFlag('on', () => inOneSnapshot(scan));
          expect(banded.map((row) => row.id)).toEqual(single.map((row) => row.id));
        }
      }
    },
    WALK_TIMEOUT_MS,
  );

  it(
    'in one REPEATABLE READ snapshot: a keyset walk in pages of 1 and 2',
    async () => {
      for (const pageSize of [1, 2]) {
        const walk = async (read: (scan: EngagementRankScan) => Promise<{ id: string }[]>) => {
          const served: string[] = [];
          let after: EngagementRankScan['after'];
          for (let page = 0; page < 50; page += 1) {
            const rows = (await read({ ...videoScan(pageSize), after })) as Awaited<
              ReturnType<typeof selectPostsByEngagementRank>
            >;
            served.push(...rows.map((row) => row.id));
            if (rows.length < pageSize) break;
            const last = rows[rows.length - 1];
            after = { score: last.engagementScore, createdAt: last.createdAt, id: last.id };
          }
          return served;
        };
        const single = await withFlag('off', () => walk(selectPostsByEngagementRank));
        const banded = await withFlag('on', () => walk(inOneSnapshot));
        expect(single.length).toBeGreaterThan(1);
        expect(banded).toEqual(single);
      }
    },
    WALK_TIMEOUT_MS,
  );

  it('readSingle reads with the single query, on any page', async () => {
    const served: [string, boolean][] = [];
    const after = { score: 1_000, createdAt: new Date(NOW), id: 'zzzz' };
    await withFlag('on', () =>
      getDb()
        .transaction(async (tx) => {
          await tx
            .delete(postEngagementRanks)
            .where(eq(postEngagementRanks.postId, positiveVideoId));
          for (const [label, extra] of [
            ['banded', {}],
            ['readSingle', { readSingle: true }],
            ['banded after a cursor', { after }],
            ['readSingle after a cursor', { after, readSingle: true }],
          ] as const) {
            const rows = await selectPostsByEngagementRank({ ...videoScan(5), db: tx, ...extra });
            served.push([label, rows.some((row) => row.id === positiveVideoId)]);
          }
          tx.rollback();
        })
        .catch((error: unknown) => {
          if (!(error instanceof TransactionRollbackError)) throw error;
        }),
    );
    expect(served).toEqual([
      ['banded', false],
      ['readSingle', true],
      ['banded after a cursor', false],
      ['readSingle after a cursor', true],
    ]);
  });

  it('switches only a slow full Trending window and gives up a slower side read', async () => {
    forgetPositiveRuns();
    const clock = spyOn(performance, 'now');
    try {
      let now = 0;
      let step = 0;
      clock.mockImplementation(() => (now += step));
      await getDb()
        .transaction(async (tx) => {
          // Keep many positive rows so a switch back cannot be due to a short read.
          const scan: EngagementRankScan = {
            lane: 'trending',
            db: tx,
            where: scoped(),
            tiebreak: 'createdAt',
            limit: 1,
          };
          const [top] = await selectPostsByEngagementRank({ ...scan, readSingle: true });
          await tx.delete(postEngagementRanks).where(eq(postEngagementRanks.postId, top.id));
          const first = async (costKey: string, elapsed: number) => {
            step = elapsed;
            const [row] = await selectPostsByEngagementRank({ ...scan, costKey });
            return row.id === top.id;
          };
          expect(await first('de', 0)).toBe(true);
          expect(await first('de', 300)).toBe(true);
          expect(await first('es', 0)).toBe(true);
          expect(await first('de', 10)).toBe(false);
          expect(await first('de', 500)).toBe(false);
          expect(await first('de', 0)).toBe(true);
          tx.rollback();
        })
        .catch((error: unknown) => {
          if (!(error instanceof TransactionRollbackError)) throw error;
        });
    } finally {
      clock.mockRestore();
      forgetPositiveRuns();
    }
  });

  it('with a costKey, a first page reads banded only once the single query showed it fills', async () => {
    forgetPositiveRuns();
    // Inside a transaction that is rolled back, the positive video post loses its
    // side row, so the banded read (which reads the side table) leaves it out and
    // the single query (which reads `posts`) keeps it: which one served is visible.
    // At a limit of 1 that post alone fills the single query's page.
    const served: [string, boolean][] = [];
    await withFlag('on', () =>
      getDb()
        .transaction(async (tx) => {
          await tx
            .delete(postEngagementRanks)
            .where(eq(postEngagementRanks.postId, positiveVideoId));
          const read = async (label: string, extra: Partial<EngagementRankScan> = {}) => {
            const rows = await selectPostsByEngagementRank({
              ...videoScan(1),
              db: tx,
              costKey: 'k',
              ...extra,
            });
            served.push([label, rows.some((row) => row.id === positiveVideoId)]);
          };
          await read('unknown: the single query, which shows the page fills');
          await read('known to fill: banded, whose positive run is now short');
          await read('so the single query again');
          // A page after a cursor neither consults nor sets the memory.
          await read('after a cursor: banded', {
            after: { score: 1_000, createdAt: new Date(NOW), id: 'zzzz' },
          });
          await read('another key: unknown', { costKey: 'other' });
          // Unknown, then known not to fill (its page reaches the zero run): the single query both times.
          await read('a key that does not fill: the single query', { costKey: 'rare', limit: 5 });
          await read('and again', { costKey: 'rare', limit: 5 });
          forgetPositiveRuns();
          await read('forgotten: unknown');
          tx.rollback();
        })
        .catch((error: unknown) => {
          if (!(error instanceof TransactionRollbackError)) throw error;
        }),
    );
    expect(served).toEqual([
      ['unknown: the single query, which shows the page fills', true],
      ['known to fill: banded, whose positive run is now short', false],
      ['so the single query again', true],
      ['after a cursor: banded', false],
      ['another key: unknown', true],
      ['a key that does not fill: the single query', true],
      ['and again', true],
      ['forgotten: unknown', true],
    ]);
    forgetPositiveRuns();
  });
});

describe('videoContinuationReadsSingle: the tail model', () => {
  const ctx = (languages: string[] | undefined, videoFilters?: FeedEngineContext['videoFilters']) =>
    ({ viewerBaseLanguages: languages, videoFilters }) as FeedEngineContext;

  afterAll(() => setVideoTailModelForTests(undefined));

  it('reads banded only above the tail rank of every language, for the filter of the page', () => {
    setVideoTailModelForTests({
      'es|portrait|20': 2,
      'en|portrait|20': 0.5,
      'es|landscape|20': 3,
      'es|portrait|30': 2.5,
    });
    // Default filter (portrait, 20 s).
    expect(videoContinuationReadsSingle(ctx(['es']), 5, 31)).toBe(false);
    expect(videoContinuationReadsSingle(ctx(['es']), 2, 31)).toBe(true); // at the tail
    expect(videoContinuationReadsSingle(ctx(['es']), 0, 31)).toBe(true); // the zero run
    // Several languages: above the highest of their tails.
    expect(videoContinuationReadsSingle(ctx(['en', 'es']), 1, 31)).toBe(true);
    expect(videoContinuationReadsSingle(ctx(['en', 'es']), 2.5, 31)).toBe(false);
    // A language with no tail (fewer than four pages of rows): single.
    expect(videoContinuationReadsSingle(ctx(['es', 'fi']), 50, 31)).toBe(true);
    // The filter's own bucket.
    expect(videoContinuationReadsSingle(ctx(['es'], { orientation: 'landscape' }), 2.5, 31)).toBe(
      true,
    );
    expect(videoContinuationReadsSingle(ctx(['es'], { orientation: 'landscape' }), 3.5, 31)).toBe(
      false,
    );
    // A duration floor between buckets uses the stricter bucket; above every bucket: single.
    expect(videoContinuationReadsSingle(ctx(['es'], { minDurationSec: 25 }), 2.2, 31)).toBe(true);
    expect(videoContinuationReadsSingle(ctx(['es'], { minDurationSec: 25 }), 2.6, 31)).toBe(false);
    expect(videoContinuationReadsSingle(ctx(['es'], { minDurationSec: 45 }), 50, 31)).toBe(true);
    // A page bigger than the margin is measured in, or no language list: single.
    expect(videoContinuationReadsSingle(ctx(['es']), 5, 60)).toBe(true);
    expect(videoContinuationReadsSingle(ctx(undefined), 5, 31)).toBe(true);
  });

  it('reads with the single query while the model is not loaded', () => {
    setVideoTailModelForTests(null);
    expect(videoContinuationReadsSingle(ctx(['es']), 1_000, 31)).toBe(true);
  });
});
