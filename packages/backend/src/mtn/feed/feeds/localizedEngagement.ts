import {
  type EngagementRankScan,
  type EngagementRankedPost,
  selectPostsByEngagementRank,
  selectRecentTrendingPosts,
  shortRankWindow,
} from '../../../db/posts/engagementRankScan';
import { LOCALIZED_RANK_WINDOW_MS, LOCALIZED_WEEKLY_WINDOWS_MS } from '../../../utils/feedUtils';
import { LocalTtlCache } from '../../../utils/localTtlCache';
import { isStatementTimeout, withStatementTimeout } from '../../../utils/withStatementTimeout';

// A sparse language can exhaust the 15 s pool timeout on each of the
// source windows. Remember only that cost, never posts or viewer ids.
const slowScans = new LocalTtlCache<true>({ maxEntries: 200, ttlMs: 120_000 });

/**
 * For localized pools whose progress is the set of already scanned ids.
 * A rank cursor would skip older high scorers outside a timeout's recent
 * pool. Stateless scans must therefore keep their exact ordering instead.
 */
export async function localizedEngagement(
  scan: EngagementRankScan & {
    lane: 'trending' | 'popular';
    tiebreak: 'createdAt';
    after?: never;
    languages: readonly string[];
  },
): Promise<EngagementRankedPost[]> {
  // A slow month uses a different plan. Do not divert subsequent
  // week-long first pages away from the fast covering index.
  const key = JSON.stringify([
    scan.lane,
    scan.limit,
    scan.lane === 'popular' && shortRankWindow(scan.window),
    ...scan.languages,
  ]);
  const { since, until } = scan.window ?? {};
  const anchor =
    scan.lane === 'popular' &&
    since &&
    until &&
    until.getTime() - since.getTime() === LOCALIZED_RANK_WINDOW_MS
      ? until.getTime()
      : undefined;
  const windows =
    anchor === undefined
      ? [scan.window]
      : LOCALIZED_WEEKLY_WINDOWS_MS.map((ms) => ({ since: new Date(anchor - ms), until }));
  if (!slowScans.get(key)) {
    try {
      return await withStatementTimeout(
        750,
        async (db) => {
          const rows: EngagementRankedPost[] = [];
          let boundary: Date | undefined;
          for (const window of windows) {
            // A short slice is exhausted. Read only the next older week, in
            // this same snapshot. Its leaders can displace even the top row
            // already seen, so each slice needs the entire limit.
            const slice = await selectPostsByEngagementRank({
              ...scan,
              db,
              oneSnapshot: true,
              window: boundary ? { ...window, until: boundary, untilExclusive: true } : window,
              costKey: scan.lane === 'trending' ? key : undefined,
            });
            if (!boundary && slice.length >= scan.limit) return slice;
            rows.push(...slice);
            if (rows.length >= scan.limit) {
              // Stable ties retain SQL order within each slice and place
              // newer weeks first without rounding PostgreSQL timestamps.
              return rows
                .sort((a, b) => b.engagementScore - a.engagementScore)
                .slice(0, scan.limit);
            }
            boundary = window?.since;
          }
          return rows;
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    } catch (error) {
      if (!isStatementTimeout(error)) throw error;
      slowScans.set(key, true);
    }
  }
  // A timeout rolls back the whole snapshot. Retry the original cumulative
  // ranges: the bounded recent pool cannot be merged like exact rank slices.
  for (const window of windows) {
    const rows = await selectRecentTrendingPosts({ ...scan, window });
    if (rows.length >= scan.limit || window === windows.at(-1)) return rows;
  }
  return [];
}
