import { hiddenTopicNames } from '../../../../services/topics/topicNames';
import {
  withoutExcludedTopicPreferences,
  withoutExcludedUserTopics,
} from '../../../../services/topics/excludedUserTopics';
import { expandSubjects } from '../../../../services/moderation/contentClassification/topicHierarchy';
import { HIDDEN_TOPIC_MULTIPLIER } from '../../../../services/feed/ranking/signals/negativePenalty';
/**
 * Discovery / media source modules — the Videos, Media, Explore candidate
 * queries and the anonymous/never-blank "popular" fallbacks. Each reproduces the
 * pre-existing feed's exact predicate + ranking; the engine adds the
 * ranking/slicing/pagination wrapper.
 *
 * Internal (not user-composable): they mirror bespoke preset feeds.
 */

import { MtnConfig, PostVisibility } from '@mention/shared-types';
import {
  and,
  arrayOverlaps,
  desc,
  eq,
  exists,
  getTableColumns,
  gte,
  inArray,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { hasVideoReserve } from '../videoReserve';
import { unionAll } from 'drizzle-orm/pg-core';
import { getDb, type DatabaseOrTransaction } from '../../../../db/postgres';
import { isStatementTimeout, withStatementTimeout } from '../../../../utils/withStatementTimeout';
import {
  playlistItems,
  playlists,
  postClassificationTopicRefs,
  postMedia,
  posts,
} from '../../../../db/schema';
import { assemblePostRecords, assembleShellRecords } from '../../../../db/posts/postRepository';
import {
  durationBandOf,
  getCoWatchScores,
  type VideoDurationBand,
} from '../../../../services/watch/videoSignals';
import {
  FeedQueryBuilder,
  authorNotInSql,
  excludeSeenSql,
  notARepostSql,
  notCollapsedCrosspostSql,
} from '../../../../utils/feedQueryBuilder';
import { engagementRankSql } from '../../../../db/schema/posts';
import {
  type EngagementRankKeyset,
  type EngagementRankLane,
  type EngagementRankScan,
  type EngagementRankedPost,
  readsEngagementRankTable,
  selectPostsByEngagementRank,
} from '../../../../db/posts/engagementRankScan';
import { rankingWeight } from '../../../../utils/rankingWeight';
import { localizedEngagement } from '../../feeds/localizedEngagement';
import {
  fetchWithRecencyFallback,
  LOCALIZED_RECENCY_WINDOWS_MS,
} from '../../../../utils/feedUtils';
import { logger } from '../../../../utils/logger';
import { buildPreferredTopicWeights } from '../../../../services/feed/ranking/signalContext';
import { ScoreCursor, chronoOrderBy, type ScoreCursorData } from '../../CursorBuilder';
import { recordFeedSourceFailed } from '../../feedMetrics';
import { discoverySafeSql, filterDiscoverable } from '../../feedSafety';
import {
  audienceWithoutLanguageFilterSql,
  discoveryLanguageSql,
  viewerLanguageFilter,
  viewerLanguageSql,
} from '../../feedLanguage';
import {
  newestVideoWindowSql,
  videoWindowHint,
  popularVideoScanKey,
  videoContinuationReadsSingle,
  scanChronologicalVideos,
  scanPopularVideos,
  scanVideoSupplement,
  VIDEO_WINDOW_MEDIA_ROWS,
} from './videoLanguageWindow';
import type { CandidatePost, FeedEngineContext, SourceModule } from '../types';

/**
 * WHY NO SOURCE CARRIES A PER-QUERY TIMEOUT — a deliberate placement, not a
 * missing guard.
 *
 * The serving process opens its pool with a `statement_timeout`
 * (`config.postgres.statementTimeoutMs`, `db/postgres.ts`), which covers every
 * query including the ones nobody remembered to annotate and cannot drift from a
 * constant copied into thirty call sites. Reproducing it here would wrap each
 * scan in `BEGIN; SET LOCAL statement_timeout …; …; COMMIT;` — two extra round
 * trips on a path that issues eight source queries in parallel per feed page.
 */

/**
 * The engagement composite the popular / explore / trending aggregations ORDER
 * their candidate pool by. The single source of truth for that ordering, so the
 * discovery lanes can never drift from each other.
 *
 * The expression itself lives on the SCHEMA (`engagementRankSql`, `db/schema/posts.ts`)
 * rather than here, and that is not filing: `posts_engagement_rank_idx` is built
 * over it, Postgres matches an expression index by comparing parsed expressions,
 * and an index and a query that spell the same composite in two places agree
 * until the first weight change and then silently stop — leaving the popular scan
 * reading the whole table again with nothing red. Keeping both sides on one
 * function is what makes that unrepresentable. The same holds for the SQL copy
 * that keeps `post_engagement_ranks` (`post_engagement_rank()`), which
 * `postEngagementRanks.test.ts` holds to this one value for value.
 *
 * It is deliberately NOT the same expression as
 * `services/feed/ranking/nativeEngagement.ts` `nativeWeightedEngagement`, which scores
 * the candidates this query returns. The four counters it weighs are the ones a
 * write path maintains and that carry signal at selection time: `saves` is
 * written but measures 0 across the discovery corpus, and ordering CANDIDATES by
 * `views` would rank by exposure and feed itself. Ranking reads both, one stage
 * later, where the pool is already chosen.
 */
export function engagementScoreSql(): SQL<number> {
  return engagementRankSql(posts);
}

/**
 * WHY NEITHER OF THE TWO SOURCES BELOW APPLIES THE CURSOR — the question this
 * file will be asked again.
 *
 * `videos` and `media` are RANKED sources, not pre-scored ones and not
 * chronological ones. They hand the engine an unordered candidate POOL; the
 * engine scores it in process (`FeedRankingService.rankPosts`) and paginates the
 * RESULT by a score window (`FeedEngine.finalizeRanked`). Nothing about their
 * output is ordered by id, so an id bound here narrows the pool on an axis
 * neither layer sorts by: a post that scored just BELOW the cursor — exactly the
 * page-two candidate the score window is there to admit — is dropped before
 * ranking ever sees it, and since the bound only ever moves down it can never
 * come back in that session.
 *
 * Nothing is lost by dropping it. Forward progress is the SCORE window's job and
 * it needs no help: every item on the emitted page scores at or above that
 * page's cursor anchor, so the window excludes the whole page by construction.
 * The seen set (`ctx.seenPostIds`, threaded into the predicate below) is what
 * slides the candidate window forward so the pool keeps refilling.
 */

/** Run a candidate scan under the discovery statement timeout. */
async function selectCandidates(
  where: SQL,
  orderBy: SQL[],
  limit: number,
): Promise<CandidatePost[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(posts)
    .where(where)
    .orderBy(...orderBy)
    .limit(limit);
  return assemblePostRecords(rows, db);
}

/**
 * Everything a DISCOVERY query guards on: the sensitive filter, and the reader's
 * languages.
 *
 * One function because the sibling file already learned this lesson the hard way.
 * `withDiscoveryGuards` in `feeds/forYouCandidateSources.ts` states it: "a guard
 * stated per-lane is a guard a new lane inherits nothing of… how `popularSource`
 * ended up the one discovery surface with no language predicate at all". That
 * argument applies verbatim here, where the same two predicates were hand-written
 * at all six discovery sources in this file.
 *
 * Returns an `SQL` for `and(...)` to absorb; `viewerLanguageSql` yields
 * `undefined` for an unknown reader and `and` drops it.
 */
function discoveryGuardsSql(ctx: FeedEngineContext): SQL {
  return and(
    discoverySafeSql(),
    discoveryLanguageSql(ctx),
    ctx.paginationSession && ctx.rankingAsOf
      ? lte(posts.createdAt, new Date(ctx.rankingAsOf))
      : undefined,
  ) as SQL;
}

function boundedVideoConditions(ctx: FeedEngineContext, limit = VIDEO_WINDOW_MEDIA_ROWS): SQL {
  return and(
    newestVideoWindowSql(ctx, limit),
    FeedQueryBuilder.videoPostConditions(),
    discoveryGuardsSql(ctx),
  ) as SQL;
}

function readableVideoConditions(ctx: FeedEngineContext, window: SQL) {
  return and(
    window,
    FeedQueryBuilder.videoPostConditions(),
    discoveryGuardsSql(ctx),
    excludedVideoAuthors(ctx),
  );
}

function excludedVideoAuthors(ctx: FeedEngineContext): SQL | undefined {
  return authorNotInSql([
    ...new Set([
      ...(ctx.excludedAuthorIds ?? []),
      ...(ctx.userBehavior?.hiddenAuthors ?? []),
      ...(ctx.userBehavior?.mutedAuthors ?? []),
      ...(ctx.userBehavior?.blockedAuthors ?? []),
    ]),
  ]);
}

/**
 * The Videos lane's chronological candidate scan, driven from `post_media`.
 *
 * The shape is the point. Ordering on `post_media.post_created_at` is what lets
 * `post_media_video_chrono_idx` answer the whole question — matching video media,
 * newest first — so the scan walks the page and stops. Driven from `posts`
 * instead, as it was, the planner walks a chronological index over `posts` and
 * probes `post_media` once per candidate: measured on 275k posts (39,285 video)
 * with a full 1,000-id seen set, 7,494 posts probed and 32,459 buffers for a page
 * of 60, against 398 media rows and 1,995 buffers here.
 *
 * The seen set is what makes that difference matter rather than being a
 * micro-optimisation: those ids are the posts the lane just showed, so they sit at
 * the head of the chronological order and the scan has to walk PAST all of them.
 * The old shape paid that in post probes, and its cost grew with the seen set —
 * 1,420 posts scanned at zero seen ids against 7,494 at a thousand. This one pays
 * it in index entries on a table an order of magnitude smaller.
 *
 * `DISTINCT ON` is load-bearing and is the one thing the `EXISTS` form got free:
 * a post carrying two matching media rows joins to two rows. Its expressions are
 * the leading `ORDER BY` terms because Postgres requires that, and they are the
 * pair that identifies a post here — both media rows of one post share its
 * `post_id` AND its `post_created_at`, so the pair collapses them.
 *
 * A NULL `post_created_at` (see the migration: rows written between it landing and
 * the new code deploying) cannot drop a post from the lane. The JOIN is on
 * `post_id`; this column is only ORDERED on, and `desc nulls last` puts such a row
 * at the bottom of the lane rather than out of it.
 */
async function selectVideoRowsByMediaChrono(
  db: DatabaseOrTransaction,
  ctx: FeedEngineContext,
  cap: number,
) {
  return db
    .selectDistinctOn([postMedia.postCreatedAt, postMedia.postId], getTableColumns(posts))
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .where(
      and(
        FeedQueryBuilder.videoMediaConditions({
          orientation: ctx.videoFilters?.orientation,
          minDurationSec: ctx.videoFilters?.minDurationSec,
        }),
        FeedQueryBuilder.videoPostConditions(),
        // On the MEDIA row's post id: the seen posts sit at the head of the
        // chronological order, and testing them here steps over each one on its
        // index entry instead of probing `posts` for it — 2,106 buffers against
        // 6,232 for a full 1,000-id seen set (production, 2026-10-19).
        excludeSeenSql(ctx.seenPostIds ?? [], postMedia.postId),
        discoveryGuardsSql(ctx),
        excludedVideoAuthors(ctx),
      ),
    )
    .orderBy(
      sql`${postMedia.postCreatedAt} desc nulls last`,
      sql`${postMedia.postId} desc nulls last`,
    )
    .limit(cap);
}

/**
 * The Videos lane's candidates. A reader with no language predicate walks the
 * media index alone; one with a predicate goes through the bounded window of
 * `videoLanguageWindow.ts`.
 */
async function chronologicalVideoRows(
  ctx: FeedEngineContext,
  cap: number,
): Promise<(typeof posts.$inferSelect)[]> {
  const db = getDb();
  const exact = (handle: DatabaseOrTransaction) => selectVideoRowsByMediaChrono(handle, ctx, cap);
  const rows = viewerLanguageSql(ctx.viewerBaseLanguages)
    ? await scanChronologicalVideos(
        {
          window: async () => {
            // A full chronological prefix is final. Widen only for readers
            // whose language or filters leave too few videos in that prefix.
            const read = (size: number) =>
              db
                .select()
                .from(posts)
                .where(boundedVideoConditions(ctx, size))
                .orderBy(...chronoOrderBy())
                .limit(cap);
            const first = Math.min(VIDEO_WINDOW_MEDIA_ROWS, Math.max(256, cap * 8));
            const page = await read(first);
            return page.length === cap || first === VIDEO_WINDOW_MEDIA_ROWS
              ? page
              : read(VIDEO_WINDOW_MEDIA_ROWS);
          },
          exact,
        },
        cap,
      )
    : await exact(db);

  return rows;
}

/** The localized video feed needs two orders over the same readable media.
 * Materialize only id, time and score once. Both top-N sorts reuse it, and
 * the wide post lookup takes at most cap + engagedCap ids. If the language
 * is scarce keep the exact chronological continuation, as on the plain lane.
 */
async function localizedVideoRows(ctx: FeedEngineContext, cap: number, engagedCap: number) {
  const db = getDb();
  const { window, recheck } = await videoWindowHint(ctx);
  const where = readableVideoConditions(ctx, window);
  // A hint can be stale. Prove playability for the two top-N lists before
  // returning either. If a winner disappeared, re-rank with the full live
  // predicate so the next valid video takes its place. Non-winners cannot
  // affect either order when all winners are valid.
  const read = async (checkAll: boolean) => {
    const eligible = db.$with('readable_videos').as(
      db
        .select({
          id: posts.id,
          createdAt: posts.createdAt,
          score: engagementRankSql(posts).as('video_score'),
        })
        .from(posts)
        .where(checkAll ? and(where, recheck) : where),
    );
    const chrono = [sql`${eligible.createdAt} desc nulls last`, desc(eligible.id)];
    const ids = unionAll(
      db
        .select({ id: eligible.id })
        .from(eligible)
        .orderBy(...chrono)
        .limit(cap),
      db
        .select({ id: eligible.id })
        .from(eligible)
        .orderBy(desc(eligible.score), ...chrono)
        .limit(engagedCap),
    );
    return db
      .with(eligible)
      .select({
        ...getTableColumns(posts),
        score: engagementRankSql(posts),
        playable: !checkAll && recheck ? recheck : sql<boolean>`true`,
      })
      .from(posts)
      .where(inArray(posts.id, ids))
      .orderBy(...chronoOrderBy());
  };
  const top = await read(false);
  const rows = top.every((row) => row.playable) ? top : await read(true);
  const recent = rows.slice(0, cap).map(({ score: _score, playable: _playable, ...post }) => post);
  const engaged = rows
    .slice()
    .sort((a, b) => b.score - a.score)
    .slice(0, engagedCap)
    .map(({ score: _score, playable: _playable, ...post }) => post);
  // The anonymous first page requests a ranking pool (normally 3x
  // the page size). Avoid searching all history just to complete that
  // overfetch when the window already has a full screening reserve and
  // enough independent authors. A session uses a short source result as
  // proof of exhaustion, so never shorten its scan.
  const limit = ctx.pageLimit;
  const rankedHead =
    limit &&
    !ctx.currentUserId &&
    !ctx.paginationSession &&
    !ctx.cursor &&
    hasVideoReserve(recent, limit)
      ? { key: popularVideoScanKey(ctx), pageLimit: limit }
      : undefined;
  const chronological = await scanChronologicalVideos(
    {
      window: async () => recent,
      exact: (handle) => selectVideoRowsByMediaChrono(handle, ctx, cap),
    },
    cap,
    rankedHead,
  );
  return [chronological, engaged] as const;
}

/** Recent high-engagement videos within the bounded media window, for Clips/Videos discovery blending. */
async function engagedVideoRows(
  ctx: FeedEngineContext,
  cap: number,
): Promise<(typeof posts.$inferSelect)[]> {
  if (cap <= 0) return [];
  try {
    return await scanVideoSupplement(ctx, 'engaged', (db, window) =>
      db
        .select()
        .from(posts)
        .where(readableVideoConditions(ctx, window))
        .orderBy(desc(engagementRankSql(posts)), ...chronoOrderBy())
        .limit(cap),
    );
  } catch (error) {
    logger.debug('[videos] recent-engaged video blend failed; continuing with chrono pool', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return [];
  }
}

const WATCH_TERM_LIMIT = 16;
const WATCH_RELATED_SCAN_MS = 2_000;
const WATCH_RECENT_SCAN_MS = 1_000;
const WATCH_DEEP_SCAN_MS = 750;
const WATCH_RECENT_FALLBACK_ROWS = 500;

function watchSeedTerms(terms: string[] | null): string[] {
  return [...new Set((terms ?? []).map((term) => term.trim().toLowerCase()).filter(Boolean))].slice(
    0,
    WATCH_TERM_LIMIT,
  );
}

/** Load next-in-playlist / same-playlist public video post ids for a Watch anchor (`postId -> relatedness`). */
async function loadWatchPlaylistNeighbors(anchorId: string): Promise<Map<string, number>> {
  const neighbors = new Map<string, number>();
  try {
    const db = getDb();
    const anchorEntries = await db
      .select({ playlistId: playlistItems.playlistId, position: playlistItems.position })
      .from(playlistItems)
      .innerJoin(playlists, eq(playlists.id, playlistItems.playlistId))
      .where(and(eq(playlistItems.postId, anchorId), eq(playlists.visibility, 'public')))
      .limit(5);
    if (anchorEntries.length === 0) return neighbors;

    const siblingRows = await db
      .select({
        playlistId: playlistItems.playlistId,
        postId: playlistItems.postId,
        position: playlistItems.position,
      })
      .from(playlistItems)
      .where(
        inArray(
          playlistItems.playlistId,
          anchorEntries.map((e) => e.playlistId),
        ),
      )
      .limit(60);

    const anchorPosByPlaylist = new Map(
      anchorEntries.map((entry) => [entry.playlistId, entry.position]),
    );
    for (const row of siblingRows) {
      if (row.postId === anchorId) continue;
      const anchorPos = anchorPosByPlaylist.get(row.playlistId) ?? 0;
      // The immediate next items in the playlist get the highest continuity score.
      const isImmediateNext = row.position > anchorPos && row.position <= anchorPos + 3;
      const score = isImmediateNext ? 5 : 4;
      neighbors.set(row.postId, Math.max(neighbors.get(row.postId) ?? 0, score));
    }
  } catch (error) {
    logger.debug('[videos] playlist neighbor lookup failed (ignored)', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
  }
  return neighbors;
}

/** Score the bounded media window, supplemented by playlist, co-watch, and deeper corpus matches. */
async function selectWatchCandidates(
  ctx: FeedEngineContext,
  anchorId: string,
  cap: number,
): Promise<CandidatePost[]> {
  const context = { ...ctx, seenPostIds: [...(ctx.seenPostIds ?? []), anchorId] };
  const db = getDb();
  // The controller authorized the anchor. Use public, published metadata only,
  // including when a readable private anchor or a concurrent edit reaches here.
  const [[seed], anchorTopicRefRows, anchorMediaRows, anchorPlaylistNeighbors, anchorCoWatch] =
    await Promise.all([
      db
        .select({
          topics: posts.classificationTopics,
          tags: posts.hashtags,
          authorId: posts.oxyUserId,
        })
        .from(posts)
        .where(
          and(
            eq(posts.id, anchorId),
            eq(posts.visibility, PostVisibility.PUBLIC),
            eq(posts.status, 'published'),
          ),
        )
        .limit(1),
      db
        .select({
          name: postClassificationTopicRefs.name,
          topicId: postClassificationTopicRefs.topicId,
        })
        .from(postClassificationTopicRefs)
        .where(eq(postClassificationTopicRefs.postId, anchorId))
        .limit(WATCH_TERM_LIMIT),
      db
        .select({ durationSec: postMedia.durationSec })
        .from(postMedia)
        .where(and(eq(postMedia.postId, anchorId), eq(postMedia.type, 'video')))
        .limit(1),
      loadWatchPlaylistNeighbors(anchorId),
      getCoWatchScores([anchorId], 20),
    ]);

  // The other reads run beside the public/published one for speed, so they are
  // used only when it found the anchor: a private or unpublished anchor seeds
  // nothing from its topics, duration, playlists or co-watch.
  const anchorIsPublic = seed !== undefined;
  const anchorTopicRefs = anchorIsPublic ? anchorTopicRefRows : [];
  const playlistNeighbors = anchorIsPublic ? anchorPlaylistNeighbors : new Map<string, number>();
  const coWatchScores = anchorIsPublic ? anchorCoWatch : new Map<string, number>();
  const anchorDurationBand: VideoDurationBand | undefined = anchorIsPublic
    ? durationBandOf(anchorMediaRows[0]?.durationSec)
    : undefined;

  const topics = watchSeedTerms([
    ...(seed?.topics ?? []),
    ...anchorTopicRefs.map((ref) => ref.name),
  ]);
  const topicIds = [
    ...new Set(anchorTopicRefs.map((ref) => ref.topicId).filter((id): id is string => Boolean(id))),
  ];
  const tags = watchSeedTerms(seed?.tags ?? null);
  const matches: SQL[] = [];
  if (topics.length || topicIds.length) {
    const refOverlap = exists(
      db
        .select({ postId: postClassificationTopicRefs.postId })
        .from(postClassificationTopicRefs)
        .where(
          and(
            eq(postClassificationTopicRefs.postId, posts.id),
            or(
              topics.length ? inArray(postClassificationTopicRefs.name, topics) : undefined,
              topicIds.length ? inArray(postClassificationTopicRefs.topicId, topicIds) : undefined,
            ),
          ),
        ),
    );
    const topicCond = topics.length
      ? or(arrayOverlaps(posts.classificationTopics, topics), refOverlap)
      : refOverlap;
    matches.push(sql`case when ${topicCond} then 2 else 0 end`);
  }
  if (tags.length)
    matches.push(sql`case when ${arrayOverlaps(posts.hashtags, tags)} then 3 else 0 end`);
  if (seed?.authorId)
    matches.push(sql`case when ${posts.oxyUserId} = ${seed.authorId} then 1 else 0 end`);

  // The media-index window bounds matching independently of topic prevalence.
  // Zero-overlap videos remain eligible to fill a shelf with few matches.
  const where = and(
    FeedQueryBuilder.videoPostConditions(),
    discoveryGuardsSql(context),
    excludedVideoAuthors(ctx),
  );
  const relevance = matches.length ? sql<number>`(${sql.join(matches, sql` + `)})` : undefined;
  const watchRelatedness = (relevance ?? sql<null>`null`).as('watch_relatedness');
  const scan = (windowSize: number, budgetMs: number) =>
    withStatementTimeout(budgetMs, (tx) =>
      tx
        .select({ ...getTableColumns(posts), watchRelatedness })
        .from(posts)
        .where(and(newestVideoWindowSql(context, windowSize), where))
        .orderBy(...(relevance ? [desc(watchRelatedness)] : []), ...chronoOrderBy())
        .limit(cap),
    );
  const rows = await scan(
    VIDEO_WINDOW_MEDIA_ROWS,
    relevance ? WATCH_RELATED_SCAN_MS : WATCH_RECENT_SCAN_MS,
  ).catch((error: unknown) => {
    if (!isStatementTimeout(error)) throw error;
    logger.warn('[videos] Watch scan ran out of budget; ranking a smaller recent window');
    return scan(WATCH_RECENT_FALLBACK_ROWS, WATCH_RECENT_SCAN_MS);
  });

  const windowById = new Map<string, (typeof rows)[number]>();
  for (const row of rows) windowById.set(row.id, row);

  // Pull supplemental candidates outside the 5,000-newest-videos window:
  // 1) playlist / co-watch ids by PK, and
  // 2) older topic/tag/author matches when the recent window yielded fewer than `cap` related items.
  const supplementalIds = [
    ...new Set([...playlistNeighbors.keys(), ...coWatchScores.keys()]),
  ].filter((id) => !windowById.has(id) && !(context.seenPostIds ?? []).includes(id));

  const relatedInWindow = rows.filter((row) => (row.watchRelatedness ?? 0) > 0).length;
  const supplementalQueries: Array<Promise<Array<(typeof rows)[number]>>> = [];

  const hasQualifyingVideo = exists(
    db
      .select({ postId: postMedia.postId })
      .from(postMedia)
      .where(
        and(
          eq(postMedia.postId, posts.id),
          FeedQueryBuilder.videoMediaConditions({
            orientation: ctx.videoFilters?.orientation,
            minDurationSec: ctx.videoFilters?.minDurationSec,
          }),
        ),
      ),
  );

  if (supplementalIds.length > 0) {
    supplementalQueries.push(
      db
        .select({ ...getTableColumns(posts), watchRelatedness })
        .from(posts)
        .where(and(inArray(posts.id, supplementalIds), hasQualifyingVideo, where))
        .limit(cap)
        .catch(() => []),
    );
  }

  if (
    relevance &&
    relatedInWindow < cap &&
    (topics.length || topicIds.length || tags.length || seed?.authorId)
  ) {
    const deepConditions: SQL[] = [];
    if (topics.length || topicIds.length) {
      deepConditions.push(
        exists(
          db
            .select({ postId: postClassificationTopicRefs.postId })
            .from(postClassificationTopicRefs)
            .where(
              and(
                eq(postClassificationTopicRefs.postId, posts.id),
                or(
                  topics.length ? inArray(postClassificationTopicRefs.name, topics) : undefined,
                  topicIds.length
                    ? inArray(postClassificationTopicRefs.topicId, topicIds)
                    : undefined,
                ),
              ),
            ),
        ),
      );
      if (topics.length) deepConditions.push(arrayOverlaps(posts.classificationTopics, topics));
    }
    if (tags.length) deepConditions.push(arrayOverlaps(posts.hashtags, tags));
    if (seed?.authorId) deepConditions.push(eq(posts.oxyUserId, seed.authorId));

    const excludeWindowIds = [...windowById.keys(), ...(context.seenPostIds ?? [])];
    // This one reads the whole corpus, not the media window, and runs on most
    // Watch pages, so it gets the same kind of budget as the window scan.
    supplementalQueries.push(
      withStatementTimeout(WATCH_DEEP_SCAN_MS, (tx) =>
        tx
          .select({ ...getTableColumns(posts), watchRelatedness })
          .from(posts)
          .where(
            and(or(...deepConditions), excludeSeenSql(excludeWindowIds), hasQualifyingVideo, where),
          )
          .orderBy(desc(engagementRankSql(posts)), ...chronoOrderBy())
          .limit(Math.max(1, cap - relatedInWindow)),
      ).catch((error: unknown) => {
        logger.debug('[videos] Watch deep match skipped', {
          reason: isStatementTimeout(error)
            ? 'statement timeout'
            : error instanceof Error
              ? error.message
              : 'unknown',
        });
        return [];
      }),
    );
  }

  const supplementalBatches = supplementalQueries.length
    ? await Promise.all(supplementalQueries)
    : [];

  const combinedRows = [...rows];
  for (const batch of supplementalBatches) {
    for (const row of batch) {
      if (!windowById.has(row.id)) {
        windowById.set(row.id, row);
        combinedRows.push(row);
      }
    }
  }

  // Recompute total relatedness (base match + playlist + co-watch) and sort cleanly.
  const scoredRows = combinedRows
    .map((row) => {
      const base = row.watchRelatedness ?? null;
      const playlistBonus = playlistNeighbors.get(row.id) ?? 0;
      const coWatchRaw = coWatchScores.get(row.id) ?? 0;
      const coWatchBonus = coWatchRaw > 0 ? Math.min(4, Math.round(coWatchRaw * 1.5 * 10) / 10) : 0;
      const total =
        base === null && playlistBonus === 0 && coWatchBonus === 0
          ? null
          : (base ?? 0) + playlistBonus + coWatchBonus;
      return { row, total };
    })
    .sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
    .slice(0, cap);

  const candidates: CandidatePost[] = await assemblePostRecords(
    scoredRows.map((entry) => entry.row),
    db,
  );
  candidates.forEach((post, index) => {
    const relatedness = scoredRows[index]?.total ?? null;
    if (relatedness !== null) post._watchRelatedness = relatedness;
    if (anchorDurationBand) post._watchAnchorDurationBand = anchorDurationBand;
  });
  return candidates;
}

/** `videos`: ranked candidate query for video posts, walking the media chrono index. */
export const videosSource: SourceModule = {
  id: 'videos',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, params, cap) => {
    if (ctx.videoFilters?.relatedTo) {
      return selectWatchCandidates(ctx, ctx.videoFilters.relatedTo, cap);
    }
    if (params.includeTrending === true && cap >= 6) {
      const engagedCap = Math.max(2, Math.floor(cap / 3));
      const [chrono, engaged] = viewerLanguageSql(ctx.viewerBaseLanguages)
        ? await localizedVideoRows(ctx, cap, engagedCap)
        : await Promise.all([chronologicalVideoRows(ctx, cap), engagedVideoRows(ctx, engagedCap)]);
      // The chrono scan alone fills `cap`, so the engaged videos it did not
      // already return take the place of its oldest rows. Those rows are not
      // lost: they are unseen, so the next page's scan finds them again.
      const chronoIds = new Set(chrono.map((post) => post.id));
      const extraEngaged = engaged.filter((post) => post?.id && !chronoIds.has(post.id));
      // Hydrate only the final unique set. Both lanes used to load all
      // child tables, even for the same videos and discarded tail.
      return assemblePostRecords([
        ...chrono.slice(0, Math.max(0, cap - extraEngaged.length)),
        ...extraEngaged,
      ]);
    }
    return assemblePostRecords(await chronologicalVideoRows(ctx, cap));
  },
};

function strongestVideoAffinities(weights: ReadonlyMap<string, number>): string[] {
  return [...weights]
    .sort((left, right) => right[1] - left[1])
    .slice(0, MtnConfig.feed.candidateSources.maxPreferredTopics)
    .map(([value]) => value);
}

/** Supplement the chronological pool with eligible videos matching established interests and co-watch. */
export const videoAffinitySource: SourceModule = {
  id: 'videoAffinity',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const selected = ctx.readerInterests?.selected ?? [];
    const preferredTopics = withoutExcludedTopicPreferences(
      ctx.userBehavior?.preferredTopics ?? [],
    );
    const watchedTopics = ctx.watchedVideoTopics;
    const coWatchSeeds = ctx.coWatchSeedIds ?? [];
    if (
      !ctx.currentUserId ||
      ctx.videoFilters?.relatedTo ||
      (selected.length === 0 &&
        preferredTopics.length === 0 &&
        (!watchedTopics || watchedTopics.size === 0) &&
        coWatchSeeds.length === 0)
    ) {
      return [];
    }
    // A small sample supplements page one. Its short result also exhausts the
    // source in a ranked session, where the normal video source keeps paging.
    // Stateless pages reuse the score cursor and seen state to refill the pool.
    const sampleSize = Math.floor(Math.min(cap, ctx.pageLimit ?? cap) / 2);
    if (sampleSize < 1) return [];

    const topicWeights = buildPreferredTopicWeights(preferredTopics);
    const mergedByName = new Map(topicWeights.byName);
    if (watchedTopics && watchedTopics.size > 0) {
      for (const [topic, watchWeight] of watchedTopics) {
        const key = topic.trim().toLowerCase().replace(/^#/, '');
        if (!key) continue;
        mergedByName.set(key, Math.max(mergedByName.get(key) ?? 0, watchWeight));
      }
    }

    const requested = [...new Set([...selected, ...strongestVideoAffinities(mergedByName)])].slice(
      0,
      MtnConfig.feed.candidateSources.maxPreferredTopics,
    );
    const names = expandSubjects(requested);
    const ids = strongestVideoAffinities(topicWeights.byId);
    const coWatchScores =
      coWatchSeeds.length > 0 ? await getCoWatchScores(coWatchSeeds, 15) : new Map();
    const coWatchIds = [...coWatchScores.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id)
      .filter((id) => !(ctx.seenPostIds ?? []).includes(id))
      .slice(0, sampleSize);

    if (names.length === 0 && ids.length === 0 && coWatchIds.length === 0) return [];

    try {
      const db = getDb();
      let topicCandidates: CandidatePost[] = [];
      if (names.length > 0 || ids.length > 0) {
        const referenceMatch = exists(
          db
            .select({ postId: postClassificationTopicRefs.postId })
            .from(postClassificationTopicRefs)
            .where(
              and(
                eq(postClassificationTopicRefs.postId, posts.id),
                or(
                  names.length ? inArray(postClassificationTopicRefs.name, names) : undefined,
                  ids.length ? inArray(postClassificationTopicRefs.topicId, ids) : undefined,
                ),
              ),
            ),
        );
        const interestMatch = names.length
          ? or(
              referenceMatch,
              arrayOverlaps(posts.classificationTopics, names),
              arrayOverlaps(posts.hashtags, names),
            )
          : referenceMatch;
        const rows = await scanVideoSupplement(ctx, 'affinity', (tx, window) =>
          tx
            .select()
            .from(posts)
            .where(and(readableVideoConditions(ctx, window), interestMatch))
            .orderBy(desc(engagementRankSql(posts)), ...chronoOrderBy())
            .limit(sampleSize),
        );
        topicCandidates = await assemblePostRecords(rows, db);
      }

      if (coWatchIds.length === 0 || topicCandidates.length >= sampleSize) {
        return topicCandidates;
      }

      const existingIds = new Set(topicCandidates.map((p) => p.id));
      const missingCoWatchIds = coWatchIds.filter((id) => !existingIds.has(id));
      if (missingCoWatchIds.length === 0) return topicCandidates;

      const hasQualifyingVideo = exists(
        db
          .select({ postId: postMedia.postId })
          .from(postMedia)
          .where(
            and(
              eq(postMedia.postId, posts.id),
              FeedQueryBuilder.videoMediaConditions({
                orientation: ctx.videoFilters?.orientation,
                minDurationSec: ctx.videoFilters?.minDurationSec,
              }),
            ),
          ),
      );

      const coWatchRows = await db
        .select()
        .from(posts)
        .where(
          and(
            inArray(posts.id, missingCoWatchIds),
            FeedQueryBuilder.videoPostConditions(),
            discoveryGuardsSql(ctx),
            excludedVideoAuthors(ctx),
            hasQualifyingVideo,
          ),
        )
        .limit(sampleSize - topicCandidates.length);
      const coWatchCandidates = await assemblePostRecords(coWatchRows, db);
      return [...topicCandidates, ...coWatchCandidates].slice(0, sampleSize);
    } catch (error) {
      // The affinity pool is supplemental, including on the stateless path
      // where a rejected source would otherwise fail the entire page.
      recordFeedSourceFailed('videos', 'videoAffinity');
      logger.warn('[videos] topic affinity retrieval failed; using the chronological pool', {
        timedOut: isStatementTimeout(error),
      });
      return [];
    }
  },
};

/** `media`: ranked candidate query for media posts (wraps `buildMediaFeedQuery`). */
export const mediaSource: SourceModule = {
  id: 'media',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) =>
    selectCandidates(
      and(
        FeedQueryBuilder.buildMediaFeedQuery(ctx.seenPostIds ?? []),
        discoveryGuardsSql(ctx),
      ) as SQL,
      chronoOrderBy(),
      cap,
    ),
};

/**
 * Build the bounded RELEVANCE multiplier for Discover from the viewer's signals —
 * a SOFT lift on top of engagement×recency (never a filter). Neutral `1` for a
 * viewer with no signals at all.
 *
 * Each matched dimension multiplies in and the product is clamped to `maxBoost`,
 * so no single viewer signal can dominate ranking.
 *
 * There is NO language dimension here. There was one — a x1.15 lift for an
 * in-language post — and it became unobservable the moment Discover started
 * FILTERING on language: every row that survives `viewerLanguageSql` matches the
 * reader's languages, so the factor multiplied the whole result set uniformly and
 * ordered nothing. Unlike `languageMismatchPenalty`, which still covers candidates
 * reaching ranking without passing a filtered query, this factor sat in the same
 * SQL as the filter that subsumes it.
 */
function resolveExploreRelevance(ctx: FeedEngineContext): SQL {
  const cfg = MtnConfig.ranking.exploreRelevance;
  const candidateCfg = MtnConfig.feed.candidateSources;
  const NEUTRAL = sql`1::double precision`;

  // Both surviving dimensions are authenticated-only, so one early return covers
  // them — the language dimension that made this per-field is gone.
  if (!ctx.currentUserId) return NEUTRAL;

  const behavior = ctx.userBehavior as
    | { preferredTopics?: Array<{ topic?: string; weight?: number }> }
    | undefined;

  const topics = withoutExcludedTopicPreferences(behavior?.preferredTopics ?? [])
    .filter(
      (t): t is { topic: string; weight?: number } =>
        typeof t.topic === 'string' && t.topic.length > 0,
    )
    .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
    .slice(0, candidateCfg.maxPreferredTopics)
    .map((t) => t.topic.toLowerCase());

  const region =
    typeof ctx.viewerRegion === 'string' && ctx.viewerRegion.length > 0
      ? ctx.viewerRegion
      : undefined;

  if (topics.length === 0 && !region) return NEUTRAL;

  const factors: SQL[] = [];

  // `arrayOverlaps` is array OVERLAP (`&&`): a non-empty intersection. It goes through drizzle's OPERATOR rather than a
  // hand-written `${topics}::text[]`, because a bare JS array interpolated into a
  // `sql` template is bound as one untyped parameter and postgres.js stringifies
  // it to `tech,news` — which Postgres rejects with `malformed array literal`.
  // The operator maps the value through the COLUMN, which knows to emit
  // `{"tech","news"}`.
  //
  // `coalesce(…, false)` is required because both classification arrays are
  // NULLABLE and `NULL && ARRAY[…]` is NULL: without it the CASE falls to its
  // ELSE for every unclassified post, which happens to be the same neutral `1` —
  // but it would silently become a row-dropping bug the moment this expression is
  // reused in a WHERE rather than a CASE.
  //
  // Every multiplier goes through `rankingWeight` for the reason given there: a
  // bare `${1.25}` next to the integer literal `1` in the same CASE is resolved
  // as `integer` and Postgres rejects the value at execution time.
  if (topics.length > 0) {
    factors.push(sql`(case when coalesce(${arrayOverlaps(posts.classificationTopics, topics)}, false)
      then ${rankingWeight(cfg.topicMatch)} else 1 end)`);
  }

  if (region) {
    factors.push(sql`(case when ${posts.classificationRegion} = ${region}
      then ${rankingWeight(cfg.regionMatch)} else 1 end)`);
  }

  const product = sql.join(factors, sql` * `);
  return sql`least(${rankingWeight(cfg.maxBoost)}, (${product}))::double precision`;
}

/** Exact viewer topic penalty from negativePenalty, applied before SQL keysets. */
function exploreNegativeTopicSql(ctx: FeedEngineContext): SQL {
  const hiddenTopics = ctx.currentUserId
    ? withoutExcludedUserTopics(ctx.userBehavior?.hiddenTopics ?? [])
    : [];
  if (!hiddenTopics.length) return sql`1::double precision`;
  const names = sql.join(
    [...hiddenTopicNames(hiddenTopics)].map((name) => sql`${name}`),
    sql`, `,
  );
  // Canonical refs replace the baseline topics when any refs exist; matching
  // either representation unconditionally would penalize stale baseline tags.
  const hasRefs = sql`exists (select 1 from ${postClassificationTopicRefs}
    where ${postClassificationTopicRefs.postId} = ${posts.id})`;
  const refMatch = sql`exists (select 1 from ${postClassificationTopicRefs}
    where ${postClassificationTopicRefs.postId} = ${posts.id}
      and lower(${postClassificationTopicRefs.name}) in (${names}))`;
  const hashtagMatch = sql`exists (select 1 from unnest(${posts.hashtags}) as hidden_tag(value)
    where lower(hidden_tag.value) in (${names}))`;
  const baselineMatch = sql`exists (select 1 from unnest(${posts.classificationTopics}) as hidden_topic(value)
    where lower(hidden_topic.value) in (${names}))`;
  return sql`(case when (${hashtagMatch} or ${refMatch} or (not ${hasRefs} and ${baselineMatch}))
    then ${rankingWeight(HIDDEN_TOPIC_MULTIPLIER)} else 1 end)::double precision`;
}

/**
 * The Explore score: `(1 + ln(1 + engagement)) × 0.5^(ageHours/halfLife) × relevance × topicPenalty`.
 *
 * Returned as ONE `SQL` value that the caller uses in the SELECT, the keyset
 * WHERE and the ORDER BY alike. Postgres cannot reference a select alias from
 * WHERE, and the two obvious ways around that are both worse: repeating the
 * expression by hand invites the copies to drift, and wrapping every query in a
 * derived table to expose the alias buries the predicate a reader needs to see.
 * Reusing one JS value makes drift unrepresentable.
 *
 * `now.toISOString()` rather than `now`, and the trailing cast does NOT make the
 * raw form safe: a JS `Date` interpolated into a `sql` template reaches
 * postgres.js as an unmapped value and throws
 * `TypeError: The "string" argument must be of type string … Received an
 * instance of Date` before a byte is sent. Drizzle's own comparison operators
 * (`lt`, `gte`, …) map a Date through the COLUMN and are unaffected — it is only
 * a hand-written template that has to spell the conversion out.
 */
function exploreFinalScoreSql(now: Date, relevance: SQL, negativeTopic: SQL): SQL<number> {
  const halfLifeHours = MtnConfig.ranking.recency.halfLifeMs / (1000 * 60 * 60);
  const ageHours = sql`(extract(epoch from (${now.toISOString()}::timestamptz - ${posts.createdAt})) / 3600.0)`;
  // Keep the ranking calculation in its published double-precision domain.
  // An untyped 0.5 selects PostgreSQL's arbitrary-precision numeric power;
  // casting only the final score leaves that expensive operation unchanged.
  const recencyDecay = sql`power(0.5::double precision, (${ageHours} / ${halfLifeHours})::double precision)`;
  const engagementBase = sql`(1 + ln(1 + ${engagementScoreSql()}))`;
  return sql<number>`(${engagementBase} * ${recencyDecay} * ${relevance} * ${negativeTopic})::double precision`;
}

/**
 * Probe disjoint ranges of posts_roots_chrono_idx before looking at wide
 * rows, languages or scores. A single newest-N window would let one burst
 * crowd out the rest of the day. Bounds, including ties, stay fixed across
 * a score cursor chain. Only ids cross the union.
 */
function exploreWindow(db: DatabaseOrTransaction, asOf: number, extended: boolean): SQL {
  const day = MtnConfig.feed.trendingWindowMs;
  // Take smaller samples across the older days too. One sample per
  // day always lands at the same local hour and misses whole communities.
  const horizon = extended ? MtnConfig.feed.candidateSources.recencyWindowMs : day;
  const count = Math.ceil((6 * horizon) / day);
  const bounds = Array.from(
    { length: count + 1 },
    (_, i) => asOf - Math.min(horizon, (i * day) / 6),
  );
  const band = (i: number) =>
    db
      .select({ id: posts.id })
      .from(posts)
      .where(
        and(
          eq(posts.visibility, 'public'),
          eq(posts.status, 'published'),
          eq(posts.isReply, false),
          gte(posts.createdAt, new Date(bounds[i + 1])),
          i === 0 ? lte(posts.createdAt, new Date(asOf)) : lt(posts.createdAt, new Date(bounds[i])),
        ),
      )
      .orderBy(...chronoOrderBy())
      .limit(i < 6 ? 512 : 192);
  const ids = unionAll(band(0), band(1), ...bounds.slice(3).map((_, i) => band(i + 2)));
  return sql`${posts.id} = any(array(${ids}))`;
}

/**
 * The statement budget of {@link exploreSource}'s candidate query. Under the
 * 60 s idle timeout of `oxy-alb`, so a slow build still answers instead of being
 * cut by the load balancer, and far below the 120 s the leader jobs get.
 */
const EXPLORE_STATEMENT_BUDGET_MS = 45_000;

/**
 * `explore`: pre-scored discovery aggregation (engagement×recency×relevance) of
 * non-followed public SFW content. Returns candidates decorated with a
 * `finalScore` and sorted, with the score cursor already applied — the engine's
 * pre-scored ranked path slices/diversifies/paginates it.
 *
 * Returns SHELLS (`assembleShellRecords`, flat columns only — see its doc in
 * `postRepository.ts`), not full records: `preScored: true` means this feed
 * never reaches `FeedRankingService.rankPosts` (`FeedEngine.finalizeRanked`'s
 * dedupe-only branch), so nothing downstream of this query reads
 * `content`/`authorship`/`mentions` before `PostHydrationService.hydrateSlices`
 * resolves the final page — unlike For You's lanes, Explore has no ranking
 * signal that would score a shell any differently than a fully-assembled
 * record, since scoring already happened here, in SQL, as `finalScore`. The
 * cap (`cap + 1`, `candidateMultiplier` wide) is fetched and scored the same
 * as before; only the 9-table join is deferred to the page that survives it.
 */
export const exploreSource: SourceModule = {
  pagination: 'score',
  id: 'explore',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const { currentUserId, followingIds } = ctx;
    const parsedCursor = ScoreCursor.parse(ctx.cursor);
    const rankingAsOf = parsedCursor?.asOf ?? ctx.rankingAsOf ?? Date.now();

    const excludeUserIds: string[] = [];
    if (currentUserId)
      excludeUserIds.push(
        currentUserId,
        ...(ctx.userBehavior?.hiddenAuthors ?? []),
        ...(ctx.userBehavior?.mutedAuthors ?? []),
        ...(ctx.userBehavior?.blockedAuthors ?? []),
        ...(ctx.excludedAuthorIds ?? []),
        ...(ctx.viewerPrivacy?.blockedIds ?? []),
      );
    if (followingIds?.length) excludeUserIds.push(...followingIds);

    const rankingCeiling = new Date(rankingAsOf);
    const extended = !!ctx.paginationSession && !!viewerLanguageFilter(ctx.viewerBaseLanguages);
    const trendingCutoff = new Date(
      rankingAsOf -
        (extended
          ? MtnConfig.feed.candidateSources.recencyWindowMs
          : MtnConfig.feed.trendingWindowMs),
    );

    const conditions: SQL[] = [
      eq(posts.visibility, 'public'),
      eq(posts.status, 'published'),
      notCollapsedCrosspostSql(),
      // Freeze both ends of the candidate window for the whole cursor session:
      // advancing the wall clock or publishing a new post cannot move existing
      // candidates across a page boundary.
      gte(posts.createdAt, trendingCutoff),
      lte(posts.createdAt, rankingCeiling),
      discoverySafeSql(),
      eq(posts.isReply, false),
      notARepostSql(),
    ];

    // `authorNotInSql` rather than a bare `<> all`, because the author column is
    // nullable and the comparison is NULL-propagating — see its own doc.
    const excludeAuthors = authorNotInSql(excludeUserIds);
    if (excludeAuthors) conditions.push(excludeAuthors);

    // Discover is language-filtered too — see `feedLanguage.ts` for the
    // measurement that decided it. `discoverySafeSql()` is already in
    // `conditions` above, so this adds the language half on its own rather than
    // going through `discoveryGuardsSql`.
    const language = viewerLanguageSql(ctx.viewerBaseLanguages, ctx.currentUserId);
    const readable = language ?? discoveryLanguageSql(ctx);
    if (readable) conditions.push(readable);

    const cursorExcluded = excludeSeenSql(parsedCursor?.excludeIds ?? []);
    if (cursorExcluded) conditions.push(cursorExcluded);

    const finalScore = exploreFinalScoreSql(
      rankingCeiling,
      resolveExploreRelevance(ctx),
      exploreNegativeTopicSql(ctx),
    );

    if (parsedCursor && parsedCursor.score !== Infinity && Number.isFinite(parsedCursor.score)) {
      const { score, id } = parsedCursor;
      conditions.push(
        sql`(${finalScore} < ${score} or (${finalScore} = ${score} and ${posts.id} < ${id}))`,
      );
    }

    // Sort only ids and scores. Fetch the shell columns by primary key
    // after the limit. The bounded set is independent of the score cursor.
    const scoreWindow = (tx: DatabaseOrTransaction, window?: SQL) => {
      const winners = tx
        .select({ id: posts.id, score: finalScore.as('explore_score') })
        .from(posts)
        .where(and(window, ...conditions))
        .orderBy(desc(finalScore), desc(posts.id))
        .limit(cap + 1)
        .as('winners');
      return tx
        .select({ ...getTableColumns(posts), finalScore: winners.score })
        .from(winners)
        .innerJoin(posts, eq(posts.id, winners.id))
        .orderBy(desc(winners.score), desc(winners.id));
    };
    let rows = await withStatementTimeout(EXPLORE_STATEMENT_BUDGET_MS, (tx) =>
      scoreWindow(tx, exploreWindow(tx, rankingAsOf, extended)),
    );
    // A minority language can be entirely absent from the sample. Give
    // the complete date range a short chance to fill a thin page, retaining
    // the same visibility, score and cursor predicates in both paths.
    if (language && rows.length < (ctx.pageLimit ?? cap)) {
      try {
        // With no page to fall back to, retain the original serving budget.
        rows = await withStatementTimeout(rows.length ? 1500 : EXPLORE_STATEMENT_BUDGET_MS, (tx) =>
          scoreWindow(tx),
        );
      } catch (error) {
        if (!isStatementTimeout(error) || !rows.length) throw error;
      }
    }

    const shells: CandidatePost[] = assembleShellRecords(rows);
    return shells.map((shell, index) => {
      shell.finalScore = rows[index].finalScore;
      shell._unassembled = true;
      return shell;
    });
  },
};

/**
 * Trending's primary source and the wider fallback for both Home profiles.
 * Both require public, readable roots. The fallback runs outside the regular
 * gather path for stateless pages, so the query enforces those constraints.
 */
export const popularSource: SourceModule = {
  pagination: 'popular',
  id: 'popular',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const baseConditions: SQL[] = [
      eq(posts.visibility, 'public'),
      eq(posts.status, 'published'),
      notCollapsedCrosspostSql(),
      discoverySafeSql(),
      notARepostSql(),
    ];

    // THIS source is where the language bug actually lived — it is the whole For
    // You feed for a signed-out reader, and it bypasses `FeedEngine.gatherPool`,
    // so it inherited no guard at all. `discoverySafeSql()` is already in
    // `baseConditions` above; see `feedLanguage.ts` for the measurement. The
    // language list, roots-only and the `created_at` window go to the scan as
    // options rather than predicates, so it can apply them inside its index.
    const scope: PopularScope = {
      lane: 'popular',
      isReply: false,
      languages: viewerLanguageFilter(ctx.viewerBaseLanguages),
      until: ctx.paginationSession && ctx.rankingAsOf ? new Date(ctx.rankingAsOf) : undefined,
    };

    // Exclude what the viewer has already been shown. The video and media
    // fallbacks thread the seen set through their query builders; this one built
    // its match by hand and never did, so the FIRST fallback page could re-serve
    // exactly the posts the ranked pages had just run out of — the most visible
    // moment to repeat yourself. Later pages were already fine, because the
    // keyset carries the boundary forward; it is only the ranked→fallback
    // transition, where there is no keyset yet, that had nothing to exclude on.
    const seen = excludeSeenSql(ctx.seenPostIds ?? []);
    if (seen) baseConditions.push(seen);
    // The scan states the audience with its `languages`; without them, here.
    const audience = audienceWithoutLanguageFilterSql(ctx);
    if (audience) baseConditions.push(audience);

    // This source is BOTH For You anonymous and the authenticated never-blank
    // fallback, so it is handed whatever cursor the ranked feed last emitted —
    // including a `ScoreCursor`, which is not a bare id.
    const parsedCursor = ScoreCursor.parse(ctx.cursor);
    const cursorExcluded = excludeSeenSql(parsedCursor?.excludeIds ?? []);
    if (cursorExcluded) baseConditions.push(cursorExcluded);

    const after = popularKeyset(parsedCursor);

    // A ranked session already excludes every row scanned in previous
    // windows. Do not apply a second, score-based cutoff to its recent
    // fallback. An external cursor without that history still needs the keyset.
    const languages = scope.languages;
    const sessionWindow = ctx.paginationSession && (!after || ctx.seenPostIds?.includes(after.id));
    const where = and(...baseConditions) as SQL;
    // Widen on raw rows. Only the winning window
    // needs content, attachments and authorship records.
    const rows = await fetchWithRecencyFallback(
      cap,
      (since) =>
        sessionWindow && languages
          ? localizedEngagement({
              lane: 'popular',
              languages,
              isReply: false,
              where,
              window: { since, until: scope.until },
              limit: cap,
              tiebreak: 'createdAt',
            })
          : selectPopularRows(getDb(), where, scope, since, after, cap),
      ctx.rankingAsOf ?? parsedCursor?.asOf ?? Date.now(),
      sessionWindow && languages ? LOCALIZED_RECENCY_WINDOWS_MS : undefined,
    );
    return filterDiscoverable(await assemblePopular(rows));
  },
};

/**
 * The conditions a popular source hands `selectPostsByEngagementRank` as options
 * rather than inside its predicate (see `EngagementRankScan`).
 */
interface PopularScope {
  /** Which popular lane this is (`EngagementRankScan.lane`). */
  lane: EngagementRankLane;
  /** Every post the predicate accepts has a video row (`EngagementRankScan.hasVideo`). */
  hasVideo?: true;
  isReply?: boolean;
  languages?: string[];
  /** The frozen ceiling of a pagination session. */
  until?: Date;
}

/**
 * One popular scan's rows, in order, each with the engagement score it sorted on.
 *
 * The sort every popular source orders by, and therefore the keyset it pages
 * on, is `(engagementScore desc, created_at desc, id desc)`: THREE keys, where
 * `explore` needs two. `engagementScore` carries no recency term, so every
 * zero-engagement post ties on it and `created_at` is doing real ordering work
 * rather than breaking rare ties. Ordering that bulk by id instead would be
 * meaningless — see {@link chronoOrderBy} on why `posts.id` is not a time order
 * in this schema. How the rows are read is `selectPostsByEngagementRank`'s
 * business (`db/posts/engagementRankScan.ts`); `db` lets a caller run it under a
 * statement budget (`videoLanguageWindow.ts`).
 */
function selectPopularRows(
  db: DatabaseOrTransaction,
  where: SQL,
  scope: PopularScope,
  since: Date | undefined,
  after: EngagementRankKeyset | undefined,
  cap: number,
  /** `EngagementRankScan.oneSnapshot` and `costKey`, for the video lane's exact scan. */
  hints: Pick<EngagementRankScan, 'oneSnapshot' | 'costKey' | 'readSingle'> = {},
): Promise<EngagementRankedPost[]> {
  return selectPostsByEngagementRank({
    ...hints,
    lane: scope.lane,
    db,
    where,
    window: { since, until: scope.until },
    isReply: scope.isReply,
    languages: scope.languages,
    hasVideo: scope.hasVideo,
    after,
    tiebreak: 'createdAt',
    limit: cap,
  });
}

/** Run one popular scan, stamping the engagement score each candidate sorted on. */
async function runPopular(
  where: SQL,
  scope: PopularScope,
  since: Date | undefined,
  after: EngagementRankKeyset | undefined,
  cap: number,
): Promise<CandidatePost[]> {
  return assemblePopular(await selectPopularRows(getDb(), where, scope, since, after, cap));
}

async function assemblePopular(rows: EngagementRankedPost[]): Promise<CandidatePost[]> {
  const candidates: CandidatePost[] = await assemblePostRecords(rows, getDb());
  return candidates.map((candidate, index) => {
    candidate.engagementScore = rows[index].engagementScore;
    return candidate;
  });
}

/**
 * The key a popular page continues after, in the order {@link runPopular} sorts by.
 *
 * Returns `undefined` unless the cursor is one THIS regime minted and it can
 * express the full key. Two independent requirements, both necessary:
 *
 *  - PROVENANCE (`fromPopularFallback`). `parsed.score` becomes a bound on the
 *    engagement score here, so a cursor whose score is a ranking `finalScore` —
 *    which a `neverBlank` feed hands over the moment its ranked pool empties —
 *    would compare two different quantities.
 *  - COMPLETENESS (`tiebreakAt`). A legacy cursor, or a v1 cursor minted before
 *    `tiebreakAt` existed, cannot say which `created_at` the page stopped at,
 *    and a keyset needs a value for every key it orders on.
 *
 * Failing either, the caller relies on the cursor's bounded `excludeIds` for
 * that single page instead of filtering on an axis it is not sorted by —
 * precisely the defect this replaces: an id filter under an engagement sort both
 * repeats high-engagement posts and permanently skips newer, less-engaged ones.
 *
 * The predicate itself is `engagementRankScan.ts`'s `keysetSql`, whose
 * `created_at` comparisons go through drizzle's operators for the reason given
 * there: a JS `Date` interpolated into a `sql` template throws client-side.
 */
function popularKeyset(parsed?: ScoreCursorData): EngagementRankKeyset | undefined {
  if (!parsed || !parsed.fromPopularFallback) return undefined;
  if (!Number.isFinite(parsed.score) || parsed.tiebreakAt === undefined) return undefined;
  if (!parsed.id) return undefined;
  return { score: parsed.score, createdAt: new Date(parsed.tiebreakAt), id: parsed.id };
}

/**
 * A media/video fallback's content predicate, narrowed to what its cursor has
 * not served, with the conditions the scan takes as options.
 *
 * `discoveryGuardsSql` split in two: the sensitive filter stays a predicate,
 * the language list and the session ceiling go to the scan as options.
 */
function popularContinuation(
  lane: EngagementRankLane,
  contentPredicate: SQL,
  ctx: FeedEngineContext,
): { where: SQL; scope: PopularScope; after: EngagementRankKeyset | undefined } {
  const parsed = ScoreCursor.parse(ctx.cursor);
  const conditions: SQL[] = [contentPredicate, discoverySafeSql()];
  const cursorExcluded = excludeSeenSql(parsed?.excludeIds ?? []);
  if (cursorExcluded) conditions.push(cursorExcluded);
  // The scan states the audience with its `languages`; without them, here.
  const audience = audienceWithoutLanguageFilterSql(ctx);
  if (audience) conditions.push(audience);
  return {
    where: and(...conditions) as SQL,
    scope: {
      lane,
      // Both video predicates (the exact EXISTS and #2141's window) require a
      // `post_media` row of type video, so the side table may skip non-videos.
      hasVideo: lane === 'popularVideos' ? true : undefined,
      languages: viewerLanguageFilter(ctx.viewerBaseLanguages),
      until: ctx.paginationSession && ctx.rankingAsOf ? new Date(ctx.rankingAsOf) : undefined,
    },
    after: popularKeyset(parsed),
  };
}

/** Shared engagement-sorted popular scan for the media/video fallbacks. */
async function gatherPopularByQuery(
  lane: EngagementRankLane,
  contentPredicate: SQL,
  ctx: FeedEngineContext,
  cap: number,
): Promise<CandidatePost[]> {
  const { where, scope, after } = popularContinuation(lane, contentPredicate, ctx);
  return runPopular(where, scope, undefined, after, cap);
}

/**
 * `popularVideos`: the Videos fallback.
 *
 * The cursor goes to {@link popularContinuation}, which keysets on the
 * `{engagementScore, createdAt, id}` axis this source actually sorts by. The
 * builder only supplies the CONTENT predicate plus the seen set, so a fallback
 * page cannot re-serve what the ranked pages already showed — the reason this
 * path could repeat forever.
 *
 * Every reader goes through the bounded window of `videoLanguageWindow.ts`
 * (#2141): the exact scan under a statement budget, the newest-videos window
 * when it runs out. A reader with a language predicate needed it first (the
 * scan grew with the language); one with none (a client that sends no
 * `Accept-Language`, the Android app) needs it as much: its exact scan walks the
 * engagement order probing each post for a qualifying video, and on a cold cache
 * it ran into the pool's 15 s statement timeout, a 503 that left signed-out Clips
 * empty (production, 2026-12-11: four in a row, then 18 s for the first page).
 */
export const popularVideosSource: SourceModule = {
  pagination: 'popular',
  id: 'popularVideos',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const content = FeedQueryBuilder.buildVideosQuery(ctx.seenPostIds ?? [], {
      orientation: ctx.videoFilters?.orientation,
      minDurationSec: ctx.videoFilters?.minDurationSec,
    });
    const costKey = popularVideoScanKey(ctx);
    const scan = (db: DatabaseOrTransaction, predicate: SQL, oneSnapshot?: true) => {
      const { where, scope, after } = popularContinuation('popularVideos', predicate, ctx);
      // A continuation page near the end of the positive run reads with the
      // single query (`videoContinuationReadsSingle`). Asked only when the lane
      // reads the side table at all, so the model is never loaded while it does not.
      const readSingle =
        after && readsEngagementRankTable('popularVideos')
          ? videoContinuationReadsSingle(ctx, after.score, cap)
          : undefined;
      return selectPopularRows(db, where, scope, undefined, after, cap, {
        oneSnapshot,
        costKey,
        readSingle,
      });
    };
    const rows = await scanPopularVideos(
      {
        window: () =>
          scan(
            getDb(),
            and(newestVideoWindowSql(ctx), FeedQueryBuilder.videoPostConditions()) as SQL,
          ),
        exact: (db, oneSnapshot) => scan(db, content, oneSnapshot),
      },
      { key: costKey, continuation: Boolean(ctx.cursor) },
    );
    return assemblePopular(rows);
  },
};

/** `popularMedia`: the Media fallback. Same shape as above. */
export const popularMediaSource: SourceModule = {
  pagination: 'popular',
  id: 'popularMedia',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) =>
    gatherPopularByQuery(
      'popularMedia',
      FeedQueryBuilder.buildMediaFeedQuery(ctx.seenPostIds ?? []),
      ctx,
      cap,
    ),
};

export const discoverySourceModules: SourceModule[] = [
  videosSource,
  videoAffinitySource,
  mediaSource,
  exploreSource,
  popularSource,
  popularVideosSource,
  popularMediaSource,
];
