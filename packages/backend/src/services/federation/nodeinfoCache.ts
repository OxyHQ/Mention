/**
 * The cached NodeInfo figures, shared by `GET /nodeinfo/2.0` (wired in
 * `runtimeApp.ts`) and the authenticated `GET /statistics/platform`. One cache
 * and one single-flight per process, whichever route asks.
 */
import { getRuntimeOxyClient } from '../../runtime/oxyClient';
import { createCache } from '../../utils/cache';
import { withStatementTimeout } from '../../utils/withStatementTimeout';
import {
  measureNodeinfoStatistics,
  type NodeinfoLocalUsers,
  type NodeinfoStatistics,
} from './nodeinfoStatistics';

/**
 * Nodeinfo statistics (`services/federation/nodeinfoStatistics.ts`), refreshed hourly from planner estimates and one index-only count.
 *
 * A federation-discovery statistic that other instances poll — approximate to
 * its consumers by nature. It used to be an exact `count(*)` cached for five
 * minutes, and that was still a sequential scan of `posts` (1.46M rows, 1 GB)
 * every time the entry expired: ~3.8 s and ~70k shared buffers per call, ~70
 * calls a day in Performance Insights, each holding a request-pool connection
 * and pushing hot pages out of the buffer cache (#1160). Nobody reading
 * nodeinfo can tell an hour-old estimate from a live count.
 *
 * `pg_class.reltuples` is what autovacuum's ANALYZE last measured, so it is
 * free to read and as fresh as the table's statistics. It is `-1` on a table
 * that has never been analyzed — a freshly migrated instance, the case the old
 * comment here worried about — and only then does this pay for an exact count.
 *
 * Stale-while-revalidate: an entry older than an hour is still served while one
 * background refresh runs, so no poller ever waits on the database, and a crawl
 * storm collapses onto one refresh per process (`getOrCompute`'s single-flight).
 *
 * Module scope rather than inside `createRuntimeApp`: a cache built per call
 * would silently lose its single-flight the moment anything constructed a
 * second app (a test harness, most likely).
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
export function nodeinfoStatisticsCached(): Promise<NodeinfoStatistics> {
  return nodeinfoStatsCache.getOrCompute(NODEINFO_STATS_KEY, refreshNodeinfoStatistics);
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

async function refreshNodeinfoStatistics(): Promise<NodeinfoStatistics> {
  if (Date.now() - nodeinfoRefreshFailedAt < NODEINFO_REFRESH_BACKOFF_MS) {
    throw new Error('Nodeinfo statistics refresh is backing off after a failure');
  }
  try {
    return await withStatementTimeout(NODEINFO_MEASURE_BUDGET_MS, (tx) =>
      measureNodeinfoStatistics(Date.now(), tx),
    );
  } catch (error) {
    nodeinfoRefreshFailedAt = Date.now();
    throw error;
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
