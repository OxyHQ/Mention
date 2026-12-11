/**
 * The Videos lanes for a reader with a declared language, and why they cannot be
 * left to one statement.
 *
 * The reader-language predicate is two array overlaps with their own GIN indexes
 * (`viewerLanguageSql`). Joined to a video lane, the planner may drive the whole
 * query from those indexes: read EVERY post in the reader's languages, probe each
 * for a qualifying video, then sort. The cost is then the size of the language,
 * not the size of the page. On 2026-11-29 the anonymous Videos feed answered
 * `en` in 1.8 s, `pt` in 4.8 s, `fr` in 6.2 s, `de` in 11.6 s, and `es` with a
 * 503 after the 15 s statement timeout (13.8M posts stored).
 *
 * The bounded form reads the other way round: the newest
 * {@link VIDEO_WINDOW_MEDIA_ROWS} qualifying videos off
 * `post_media_video_chrono_idx`, then those posts by primary key, then the
 * language. Its cost does not depend on the language. It cannot see further back
 * than its window, so each lane keeps the unbounded statement for what the window
 * cannot answer, under {@link VIDEO_LANGUAGE_BUDGET_MS}.
 */

import { MtnConfig } from '@mention/shared-types';
import { and, sql, type SQL } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../../../../db/postgres';
import { postMedia } from '../../../../db/schema/postContent';
import { postEngagementRanks, posts } from '../../../../db/schema/posts';
import {
  FeedQueryBuilder,
  excludeSeenSql,
  notARepostSql,
  notCollapsedCrosspostSql,
  notGifLikeVideoSql,
} from '../../../../utils/feedQueryBuilder';
import { discoverySafeSql } from '../../feedSafety';
import { logger } from '../../../../utils/logger';
import { isStatementTimeout, withStatementTimeout } from '../../../../utils/withStatementTimeout';
import { runAsBackgroundScan } from '../../../../db/queryMetrics';
import type { FeedEngineContext } from '../types';

/** Newest qualifying video media rows the bounded form considers. */
export const VIDEO_WINDOW_MEDIA_ROWS = 5_000;

/** The statement budget of an unbounded scan that has the bounded form behind it. */
export const VIDEO_LANGUAGE_BUDGET_MS = 4_000;

/** How long a scan that ran out of budget is not tried again by this process. */
const SLOW_SCAN_MEMORY_MS = 10 * 60 * 1000;
/** Languages come from a request header, so what is remembered is capped. */
const MAX_REMEMBERED_SCANS = 200;

const slowScans = new Map<string, number>();

/** Test seam: forget which scans ran out of budget. */
export function forgetSlowVideoScans(): void {
  slowScans.clear();
}

/**
 * "This post carries one of the newest qualifying videos the reader has not seen".
 * Build the array from the media index first, so Postgres can look up its posts
 * by primary key. Apply the seen predicate before the limit to advance the window.
 */
export function newestVideoWindowSql(ctx: FeedEngineContext, limit = VIDEO_WINDOW_MEDIA_ROWS): SQL {
  const newest = getDb()
    .select({ postId: postMedia.postId })
    .from(postMedia)
    .where(
      and(
        FeedQueryBuilder.videoMediaConditions({
          orientation: ctx.videoFilters?.orientation,
          minDurationSec: ctx.videoFilters?.minDurationSec,
        }),
        excludeSeenSql(ctx.seenPostIds ?? [], postMedia.postId),
      ),
    )
    .orderBy(
      sql`${postMedia.postCreatedAt} desc nulls last`,
      sql`${postMedia.postId} desc nulls last`,
    )
    .limit(limit);

  return sql`${posts.id} = any(array(${newest}))`;
}

/** A read-only transaction whose statements all see the snapshot of its first. */
const ONE_SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

interface VideoScans<Row> {
  /** The bounded form. */
  window: () => Promise<Row[]>;
  /**
   * The unbounded statement, run on `db` so it can carry a budget. `oneSnapshot`
   * says `db` is a REPEATABLE READ transaction, so separate statements on it see
   * one snapshot (`EngagementRankScan.oneSnapshot`).
   */
  exact: (db: DatabaseOrTransaction, oneSnapshot?: true) => Promise<Row[]>;
}

/**
 * A CHRONOLOGICAL lane: the window first, because a full page out of it is
 * exactly the page the unbounded statement returns (the same newest matches, the
 * same order). Only an underfilled window, which is what a rarely posted language
 * produces, runs the unbounded statement, and a rare language is the case that
 * statement is fast for. If it runs out of budget anyway, the short page is
 * served.
 */
export async function scanChronologicalVideos<Row>(
  scans: VideoScans<Row>,
  cap: number,
): Promise<Row[]> {
  const recent = await scans.window();
  if (recent.length >= cap) return recent;
  // Nothing to fall back on, so the scan keeps the pool's own timeout.
  if (recent.length === 0) return scans.exact(getDb());
  try {
    return await withStatementTimeout(VIDEO_LANGUAGE_BUDGET_MS, scans.exact);
  } catch (error) {
    if (!isStatementTimeout(error)) throw error;
    logger.warn('[videos] language scan ran out of budget; serving the recent window', {
      lane: 'videos',
    });
    return recent;
  }
}

/**
 * The ENGAGEMENT-ordered lane: the unbounded statement first, because "most
 * engaged of all time" is not what a window answers and a language that finishes
 * in time keeps that order. One that does not is ranked within the window
 * instead, and remembered for {@link SLOW_SCAN_MEMORY_MS} so the following pages
 * do not each pay the budget again.
 *
 * `continuation` is a page after the first: an empty window is then the end of
 * the feed. An empty window on page one proves nothing, so the failure stands.
 */
export async function scanPopularVideos<Row>(
  scans: VideoScans<Row>,
  options: { key: string; continuation: boolean },
): Promise<Row[]> {
  const { key, continuation } = options;
  if ((slowScans.get(key) ?? 0) > Date.now()) {
    const recent = await scans.window();
    if (recent.length > 0 || continuation) return recent;
    return scans.exact(getDb());
  }
  try {
    // REPEATABLE READ: the banded read may then append its later runs instead of
    // re-reading the first one in a single statement (`EngagementRankScan.oneSnapshot`).
    return await withStatementTimeout(
      VIDEO_LANGUAGE_BUDGET_MS,
      (tx) => scans.exact(tx, true),
      ONE_SNAPSHOT,
    );
  } catch (error) {
    if (!isStatementTimeout(error)) throw error;
    const recent = await scans.window();
    if (recent.length === 0 && !continuation) throw error;
    // Only a window with something in it is worth going straight to next time.
    if (recent.length > 0) {
      if (slowScans.size >= MAX_REMEMBERED_SCANS) slowScans.clear();
      slowScans.set(key, Date.now() + SLOW_SCAN_MEMORY_MS);
    }
    logger.warn('[videos] language scan ran out of budget; ranking the recent window', {
      lane: 'popularVideos',
    });
    return recent;
  }
}

/** What makes two popular-videos scans cost the same: languages and media filters. */
export function popularVideoScanKey(ctx: FeedEngineContext): string {
  return [
    [...(ctx.viewerBaseLanguages ?? [])].sort().join(','),
    ctx.videoFilters?.orientation ?? '',
    ctx.videoFilters?.minDurationSec ?? '',
  ].join('|');
}

/**
 * # Which continuation pages of `popularVideos` read banded
 *
 * With `FEED_ENGAGEMENT_RANKS` on for the lane, a page reads the positive ranks
 * from `post_engagement_ranks`, then rank 0 from `posts`. Where the positive run
 * ENDS inside a page (the "transition" page of a scroll) the banded read walks
 * the rest of the video index for the run's last rows and then reads, for the
 * zero run, about the posts the single query reads: measured slower than the
 * single query by 0.5-26 ms on the bench (es/square 189.6 -> 215.5 ms, fi/min30
 * 63.2 -> 69.7; #2256). Pages after it (cursor at rank 0) gain nothing either.
 *
 * So a continuation page reads banded only when its cursor is ABOVE this model's
 * tail rank: the rank of the {@link TAIL_ROWS}-th lowest positively ranked video
 * row readable in each of the reader's languages, for the page's media filter.
 * Above it at least {@link TAIL_ROWS} candidate rows (four pages) are still to
 * come, so the positive run fills the page. Otherwise, or while the model is
 * not loaded, the page reads with the single query, which is what the lane read
 * before the side table and is exact on its own: the model only chooses the
 * cheaper of two equal pages.
 *
 * The rows counted are the side table's (listed, positively ranked, `has_video`)
 * that the lane can serve: joined to `posts` for its own conditions (not a
 * collapsed crosspost, not a repost, discovery-safe) and to their video media
 * under the lane's media rule (width, height, withheld, not GIF-like, the duration floor).
 * What it cannot see (a reader's seen set) only removes rows, which is what the
 * margin of four pages is for.
 */
const TAIL_ROWS = 124;
/** The page size the margin is measured in; a bigger page reads with the single query. */
const TAIL_PAGE_ROWS = 31;
const TAIL_MODEL_MS = 60 * 60 * 1000;
const TAIL_ORIENTATIONS = ['portrait', 'landscape', 'square', 'all'] as const;
/** The duration floors with a bucket: the lane's default, and 30 s. */
const TAIL_DURATIONS = [MtnConfig.videosFeed.minDurationSec, 30] as const;

interface TailModel {
  at: number;
  /** `${language}|${orientation}|${duration floor}` -> the TAIL_ROWS-th lowest positive rank. */
  tails: Map<string, number>;
}
let tailModel: TailModel | null = null;
let tailModelLoading = false;
let tailModelOverride: Map<string, number> | null | undefined;

/** The tail model's `post_media m` columns, for the lane's GIF-like rule. */
const TAIL_MEDIA = {
  width: sql.raw('m.width'),
  height: sql.raw('m.height'),
  durationSec: sql.raw('m.duration_sec'),
  sizeBytes: sql.raw('m.size_bytes'),
  mime: sql.raw('m.mime'),
  hasAudio: sql.raw('m.has_audio'),
};

/** The model's query: one row per (language, orientation, duration floor) with at least TAIL_ROWS rows. */
function tailModelSql(): SQL {
  const ranks = postEngagementRanks;
  const buckets = TAIL_ORIENTATIONS.flatMap((orientation) =>
    TAIL_DURATIONS.map((floor) => ({ orientation, floor })),
  );
  const flags = sql.join(
    buckets.map(
      ({ orientation, floor }, index) => sql`bool_or(
        (m.duration_sec >= ${floor} or m.duration_sec is null)
        ${orientation === 'all' ? sql`` : sql`and m.orientation = ${orientation}`}
      ) as ${sql.identifier(`b${index}`)}`,
    ),
    sql`, `,
  );
  const tails = sql.join(
    buckets.map(
      (
        { orientation, floor },
        index,
      ) => sql`select l as language, ${orientation}::text as orientation,
        ${floor}::float8 as floor,
        (array_agg(v.rank order by v.rank) filter (where ${sql.identifier(`b${index}`)}))[${TAIL_ROWS}] as tail
        from v, unnest(v.languages) l group by l`,
    ),
    sql` union all `,
  );
  return sql`with v as (
      select r.post_id, r.engagement_rank as rank, r.languages, ${flags}
      from ${ranks} r
      join ${posts} on ${posts.id} = r.post_id
      join post_media m on m.post_id = r.post_id and m.type = 'video'
        and m.width > 0 and m.height > 0 and m.withheld is null and ${notGifLikeVideoSql(TAIL_MEDIA)}
      where r.has_video and r.engagement_rank > 0
        and ${notCollapsedCrosspostSql()} and ${notARepostSql()} and ${discoverySafeSql()}
      group by r.post_id, r.engagement_rank, r.languages
    )
    select * from (${tails}) t where t.tail is not null`;
}

/** Load the model in the background; no request waits for it. */
function refreshTailModel(): void {
  if (tailModelLoading) return;
  tailModelLoading = true;
  runAsBackgroundScan('popularVideos tail model', () =>
    withStatementTimeout(30_000, (tx) =>
      tx.execute<{ language: string; orientation: string; floor: number; tail: number }>(
        tailModelSql(),
      ),
    ),
  )
    .then((rows) => {
      tailModel = {
        at: Date.now(),
        tails: new Map(
          rows.map((row) => [
            `${row.language}|${row.orientation}|${Number(row.floor)}`,
            Number(row.tail),
          ]),
        ),
      };
    })
    .catch((error: unknown) => {
      logger.warn(
        '[videos] tail model unavailable; continuation pages read with the single query',
        {
          reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
        },
      );
    })
    .finally(() => {
      tailModelLoading = false;
    });
}

function currentTails(): Map<string, number> | null {
  if (tailModelOverride !== undefined) return tailModelOverride;
  if (!tailModel || Date.now() - tailModel.at > TAIL_MODEL_MS) refreshTailModel();
  return tailModel?.tails ?? null;
}

/**
 * Whether a continuation page of `popularVideos` (cursor at `cursorScore`) should
 * read with the single query rather than banded. See the model above.
 */
export function videoContinuationReadsSingle(
  ctx: FeedEngineContext,
  cursorScore: number,
  cap: number,
): boolean {
  const languages = ctx.viewerBaseLanguages ?? [];
  if (languages.length === 0 || cap > TAIL_PAGE_ROWS) return true;
  const orientation = ctx.videoFilters?.orientation ?? MtnConfig.videosFeed.defaultOrientation;
  const minDuration = ctx.videoFilters?.minDurationSec ?? MtnConfig.videosFeed.minDurationSec;
  // The smallest bucket floor at or above the page's: its rows are a subset of the page's.
  const floor = TAIL_DURATIONS.filter((bucket) => bucket >= minDuration).sort((a, b) => a - b)[0];
  if (floor === undefined) return true;
  const tails = currentTails();
  if (!tails) return true;
  let highest = 0;
  for (const language of languages) {
    const tail = tails.get(`${language}|${orientation}|${floor}`);
    if (tail === undefined) return true;
    highest = Math.max(highest, tail);
  }
  return !(cursorScore > highest);
}

/**
 * Test seam: use these tails (`language|orientation|floor` -> rank) instead of
 * loading them (`null`: as if not loaded; `undefined`: load as production does).
 */
export function setVideoTailModelForTests(tails: Record<string, number> | null | undefined): void {
  tailModelOverride =
    tails === undefined || tails === null ? tails : new Map(Object.entries(tails));
}
