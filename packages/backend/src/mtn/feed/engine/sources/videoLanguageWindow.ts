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

import { and, sql, type SQL } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../../../../db/postgres';
import { postMedia } from '../../../../db/schema/postContent';
import { posts } from '../../../../db/schema/posts';
import { FeedQueryBuilder, excludeSeenSql } from '../../../../utils/feedQueryBuilder';
import { logger } from '../../../../utils/logger';
import { isStatementTimeout, withStatementTimeout } from '../../../../utils/withStatementTimeout';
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
 * "This post carries one of the newest qualifying videos the reader has not
 * seen".
 *
 * `= any(array(…))` rather than `in (…)`: the array is built first, from the
 * chronological media index, and `posts` is then reached by primary key. Written
 * as a join the planner may again start from the language indexes, which is the
 * defect this exists to remove. The seen set is applied INSIDE, so the window
 * moves back past what was already shown.
 */
export function newestVideoWindowSql(ctx: FeedEngineContext): SQL {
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
    .limit(VIDEO_WINDOW_MEDIA_ROWS);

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
