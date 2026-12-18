/**
 * The cached NodeInfo figures, shared by `GET /nodeinfo/2.0` (wired in
 * `runtimeApp.ts`) and the authenticated `GET /statistics/platform`. One cache
 * and one single-flight per process, whichever route asks.
 */
import { getRuntimeOxyClient } from '../../runtime/oxyClient';
import { createRedisLock } from '../../utils/redisLock';
import { createCache } from '../../utils/cache';
import { withStatementTimeout } from '../../utils/withStatementTimeout';
import {
  measureNodeinfoStatistics,
  type NodeinfoLocalUsers,
  type NodeinfoStatistics,
} from './nodeinfoStatistics';

/**
 * Count local and external posts exactly once per hour. Serve the previous
 * snapshot while a single replica refreshes the counts. Only the number of
 * remote actors can be an estimate.
 */
const NODEINFO_STATS_FRESH_MS = 60 * 60 * 1000;
const NODEINFO_STATS_TTL_SECONDS = 24 * 60 * 60;
// Bump the version whenever `NodeinfoStatistics` changes shape OR MEANING (v5: the
// local/external boundary moved to the row's own provenance): Redis keeps the old
// envelope for a day, and an old entry read as the new shape 500s the endpoint.
const NODEINFO_STATS_KEY = 'nodeinfo:v5:statistics';
const nodeinfoStatsCache = createCache({
  name: 'NodeinfoStatisticsCache',
  ttlSeconds: NODEINFO_STATS_TTL_SECONDS,
  staleAfterMs: NODEINFO_STATS_FRESH_MS,
});

/**
 * Cached statistics for `GET /nodeinfo/2.0`: stale-while-revalidate with a
 * per-process single-flight. A failed refresh keeps serving the last good entry;
 * with none, it rejects and the route omits the counts.
 */
export async function nodeinfoStatisticsCached(): Promise<NodeinfoStatistics> {
  // A cold count may take tens of seconds. The routes can omit unavailable
  // totals. Let the count finish and populate the cache for the next poll.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      nodeinfoStatsCache.getOrCompute(NODEINFO_STATS_KEY, refreshNodeinfoStatistics, {
        // Publish under the lease, before a second replica can start a scan.
        ttlSecondsFor: () => null,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Nodeinfo statistics are refreshing')), 1000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The statement budget of one statistics refresh. The external side counts
 * ~14M rows through `posts_external_kind_idx`, which takes 10-15 s with a
 * cold cache, so the request pool's 15 s `statement_timeout` cancelled it again
 * and again. A cancelled refresh writes nothing, so the stale entry stayed
 * stale and every `/nodeinfo/2.0` hit started another doomed scan: 41 and 53
 * an hour on 2026-11-29 15:00-17:00 (about 15 s and millions of buffers each),
 * invisible to pg_stat_statements because cancelled statements are not
 * recorded. Its own budget lets the hourly refresh finish.
 */
const NODEINFO_MEASURE_BUDGET_MS = 120_000;
/** After a failed refresh, the stale entry is served without asking again for this long. */
const NODEINFO_REFRESH_BACKOFF_MS = 10 * 60 * 1000;
let nodeinfoRefreshFailedAt = 0;
const refreshLock = createRedisLock();

async function refreshNodeinfoStatistics(): Promise<NodeinfoStatistics> {
  if (Date.now() - nodeinfoRefreshFailedAt < NODEINFO_REFRESH_BACKOFF_MS) {
    throw new Error('Nodeinfo statistics refresh is backing off after a failure');
  }
  const lease = await refreshLock.tryAcquire(
    NODEINFO_STATS_KEY + ':refresh',
    NODEINFO_MEASURE_BUDGET_MS + 5000,
  );
  // Contention is not a failed measurement. In particular it must not
  // advance the failure backoff or renew the stale snapshot's lifetime.
  if (lease.status === 'held') throw new Error('Nodeinfo statistics are refreshing');
  try {
    const stats = await withStatementTimeout(NODEINFO_MEASURE_BUDGET_MS, (tx) =>
      measureNodeinfoStatistics(Date.now(), tx),
    );
    await nodeinfoStatsCache.set(NODEINFO_STATS_KEY, stats);
    return stats;
  } catch (error) {
    nodeinfoRefreshFailedAt = Date.now();
    throw error;
  } finally {
    if (lease.status === 'acquired') await lease.release();
  }
}

/** Test seam: forget a failed refresh. */
export function resetNodeinfoRefreshBackoffForTests(): void {
  nodeinfoRefreshFailedAt = 0;
}

const NODEINFO_USERS_KEY = 'nodeinfo:v1:local-users';
// Oxy's snapshot is already bounded (5-minute recount); this only collapses pollers.
const nodeinfoUsersCache = createCache({
  name: 'NodeinfoLocalUsersCache',
  ttlSeconds: NODEINFO_STATS_TTL_SECONDS,
  staleAfterMs: 10 * 60 * 1000,
});

/**
 * Oxy's registered-account total, stale-while-revalidate. A failed refresh keeps
 * the last good value; with none it rejects and the route omits the field.
 */
export function nodeinfoLocalUsersCached(): Promise<NodeinfoLocalUsers> {
  return nodeinfoUsersCache.getOrCompute(NODEINFO_USERS_KEY, async () => {
    const snapshot = await getRuntimeOxyClient().applicationAccountTotal();
    return {
      total: snapshot.total,
      exact: snapshot.exact,
      computedAt: snapshot.computedAt,
      stale: snapshot.stale,
    };
  });
}
