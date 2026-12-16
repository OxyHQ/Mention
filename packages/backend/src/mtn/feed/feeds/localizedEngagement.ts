import {
  type EngagementRankScan,
  type EngagementRankedPost,
  selectPostsByEngagementRank,
  selectRecentTrendingPosts,
} from '../../../db/posts/engagementRankScan';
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
  const key = JSON.stringify([scan.lane, scan.limit, ...scan.languages]);
  if (!slowScans.get(key)) {
    try {
      return await withStatementTimeout(
        750,
        (db) =>
          selectPostsByEngagementRank({
            ...scan,
            db,
            oneSnapshot: true,
            // Only Trending uses the adaptive plan. Popular starts on the rank index.
            costKey: scan.lane === 'trending' ? key : undefined,
          }),
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    } catch (error) {
      if (!isStatementTimeout(error)) throw error;
      slowScans.set(key, true);
    }
  }
  return selectRecentTrendingPosts(scan);
}
