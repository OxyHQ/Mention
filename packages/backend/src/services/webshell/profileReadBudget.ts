/**
 * How many profiles the public profile page (`/@handle`, `/c/handle`) may ask
 * Oxy for, across every Mention task: at most {@link PROFILE_READS_PER_MINUTE} a
 * minute. A cache hit asks nothing and draws nothing; only a read that goes to
 * Oxy does (a cold page, an unknown handle, a stale entry's refresh).
 *
 * WHY A BUDGET, NOT ONLY A QUEUE. Oxy limits each application's service calls
 * per surface (`rl:service:credential:`, oxy `middleware/security.ts`): 60,000
 * per 15 minutes on `api`, which every Mention call that is not federation or
 * auth shares — feeds' content-access batches, user hydration, media, and these
 * reads. Past it, Oxy answers ALL of them 429 until its window turns. Measured
 * on that surface over 2026-11-24..12-01, per 15 minutes: everything but profile
 * reads at most 44,180 (p99 33,316); profile reads at most 9,457 (p99 7,285,
 * ~490 a minute). The profile page's own queue holds 10 reads in flight per
 * task, up to four tasks: at Oxy's usual 25-50 ms that is hundreds a second,
 * enough for a crawler to spend the whole surface in a few minutes. On
 * 2026-12-01 one fetched ~12,700 profiles in 2.5 minutes.
 *
 * 600 a minute is at most 9,600 in any 15 minutes (a span touches 16 minute
 * windows), so the worst week's other traffic plus a saturated page stays near
 * 54,000, under the limit; and it is above the profile page's normal peak, so
 * people and ordinary crawling never meet it. Past it the page answers 503 with
 * `Retry-After`, as when Oxy is unavailable, and a stale entry is served as it is.
 */
import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';

/** Profile reads the profile page may send Oxy each minute, across every task. */
export const PROFILE_READS_PER_MINUTE = 600;

/**
 * The share of {@link PROFILE_READS_PER_MINUTE} one process takes when Redis
 * cannot count for every task: the service runs at most four.
 */
export const PROFILE_READS_PER_MINUTE_WITHOUT_REDIS = PROFILE_READS_PER_MINUTE / 4;

const KEY_PREFIX = 'webshell:profile-reads:v1:';
/** A counter outlives its minute by one, so a late draw still finds it. */
const KEY_TTL_SECONDS = 120;

/** The budget for this minute is spent: the read was not sent. */
export class ProfileReadBudgetSpentError extends Error {
  constructor() {
    super('Profile read budget spent for this minute');
    this.name = 'ProfileReadBudgetSpentError';
  }
}

/** This process's own count, used only while Redis cannot count. */
const local = { minute: -1, count: 0 };

function drawLocally(minute: number): boolean {
  if (local.minute !== minute) {
    local.minute = minute;
    local.count = 0;
  }
  local.count += 1;
  return local.count <= PROFILE_READS_PER_MINUTE_WITHOUT_REDIS;
}

/**
 * Take one read from this minute's budget. True when it may be sent. Never
 * throws: without a Redis answer the process counts against its own share.
 */
export async function drawProfileRead(now: number = Date.now()): Promise<boolean> {
  const minute = Math.floor(now / 60_000);
  const client = getRedisClient();
  try {
    const count = await withRedisFallback<number | null>(
      client,
      async () => {
        // A pipeline, never a MULTI (`utils/redisHelpers.ts`); the key is created
        // with its expiry first, so no counter is left without one.
        const key = `${KEY_PREFIX}${minute}`;
        const [, drawn] = await client
          .multi()
          .set(key, '0', { condition: 'NX', expiration: { type: 'EX', value: KEY_TTL_SECONDS } })
          .incr(key)
          .execAsPipeline();
        return Number(drawn);
      },
      null,
      'webshell:profile-read-budget',
    );
    if (count !== null && Number.isFinite(count)) return count <= PROFILE_READS_PER_MINUTE;
  } catch (error) {
    logger.warn('[webShell] Profile read budget could not be counted', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
  }
  return drawLocally(minute);
}

/** Test seam: forget the process's own count. */
export function resetProfileReadBudgetForTests(): void {
  local.minute = -1;
  local.count = 0;
}
