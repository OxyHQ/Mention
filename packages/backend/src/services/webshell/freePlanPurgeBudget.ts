/**
 * The fleet-wide budget of Cloudflare's FREE-plan tag, prefix and host purges.
 *
 * Cloudflare limits those purges per ACCOUNT and plan, not per caller: Free has
 * 5 requests a minute with a bucket of 25, shared by every Free zone in the
 * account ("Availability and limits", cache purge docs). mention.earth has been
 * Free since 2026-11-28 (oxy-infra runbook 74). The queue's own limiter (2 jobs
 * a second across the fleet, `queue/constants.ts`) is far above that, and job
 * delays pace only one purge at a time, so several purges at once (a domain
 * purge while a moderator restricts posts) could still spend the bucket and
 * draw 429s.
 *
 * So every call to a Free zone first takes a place in a fixed one-minute window
 * held in the queue's Redis, which every task shares: at most
 * {@link FREE_PLAN_PURGES_PER_MINUTE} a minute across the fleet. A fixed window
 * can put two windows' worth back to back across its boundary (8 in a moment),
 * well inside the bucket of 25, and the sustained rate (4 a minute) stays under
 * the refill (5 a minute), so the bucket never runs dry on our account. The
 * remaining fifth of the rate is left to anything else purging a Free zone.
 *
 * A job that finds no place is put back to wait for the next window
 * (`postPageEdgePurgeJob.ts`), which spends none of its attempts. Business
 * zones (10 a second) are bounded by the queue's limiter alone.
 */
import { config } from '../../config';
import { getQueueConnection } from '../../queue/connection';
import { logger } from '../../utils/logger';

/** Free-plan purge calls a minute, across the fleet. Cloudflare allows 5. */
export const FREE_PLAN_PURGES_PER_MINUTE = 4;

const WINDOW_MS = 60_000;
const KEY_PREFIX = 'edgepurge:free-plan:';

/** Whether this zone is on Cloudflare's Free plan (`CLOUDFLARE_FREE_PLAN_ZONES`). */
export function isFreePlanZone(zoneId: string): boolean {
  return config.edgePurge.freePlanZoneIds.includes(zoneId);
}

/**
 * Take `calls` places in this minute's Free-plan budget. Resolves 0 when they
 * were taken, or how many milliseconds to wait before asking again. Fails OPEN
 * when Redis cannot answer: the call then goes ahead, and a 429 is retried by
 * the queue like any other.
 */
export async function reserveFreePlanPurges(
  calls: number,
  now: number = Date.now(),
): Promise<number> {
  if (calls <= 0) return 0;
  const window = Math.floor(now / WINDOW_MS);
  const key = `${KEY_PREFIX}${window}`;
  try {
    const redis = getQueueConnection();
    const used = await redis.incrby(key, calls);
    if (used === calls) await redis.pexpire(key, 2 * WINDOW_MS);
    if (used <= FREE_PLAN_PURGES_PER_MINUTE) return 0;
    // Over budget: give the places back, so a waiting job does not starve the next window's count.
    await redis.decrby(key, calls);
    return (window + 1) * WINDOW_MS - now + Math.floor(Math.random() * 1_000);
  } catch (error) {
    logger.warn('[EdgePurge] Free-plan purge budget unavailable; purging without it', {
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
}
