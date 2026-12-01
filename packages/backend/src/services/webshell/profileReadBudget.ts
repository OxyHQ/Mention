/**
 * How many profiles the public profile page (`/@handle`, `/c/handle`) may ask
 * Oxy for, across every Mention task: a token bucket refilled at
 * {@link PROFILE_READS_PER_SECOND} that holds at most
 * {@link PROFILE_READ_BURST}. A cache hit asks nothing and takes nothing; only a
 * read that goes to Oxy does (a cold page, an unknown handle, a stale entry's
 * refresh).
 *
 * WHY A BUDGET, NOT ONLY A QUEUE. Oxy limits each application's service calls
 * per surface (`rl:service:credential:`, oxy `middleware/security.ts`): 60,000
 * per 15 minutes on `api`, which every Mention call that is not federation or
 * auth shares — feeds' content-access batches, user hydration, media, profile
 * reads of every kind. Past it, Oxy answers ALL of them 429 until its window
 * turns. The profile page's own queue holds 10 reads in flight per task, up to
 * four tasks: at Oxy's usual 25-50 ms that is hundreds a second, and a crawler
 * (2026-12-01: ~12,700 profiles in 2.5 minutes) could spend the whole surface.
 *
 * THE NUMBERS, measured over 2026-11-24..12-01 without the 12-01 burst:
 *  - Everything on `api` but this page's reads: at most 52,295 in any 15
 *    minutes (oxy-api EMF for Mention, less this page's reads as replayed from
 *    the ALB logs). That is already 87% of the limit.
 *  - This page's reads (the ALB replay through this cache's TTLs): at most 264
 *    in a minute and 1,990 in 15 minutes; p99 132 a minute.
 *  - The bucket lets through at most 900 × 2.5 + 600 = 2,850 in any 15
 *    minutes: 52,295 + 2,850 = 55,145, 91.9% of 60,000.
 *  - Replaying that week through it refuses no read; the bucket never fell
 *    below 401 of its 600.
 * Past it the page answers 503 with `Retry-After`, as when Oxy is unavailable,
 * and a stale entry is served as it is.
 */
import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';

/** Profile reads the bucket gains each second, across every task. */
export const PROFILE_READS_PER_SECOND = 2.5;
/** Profile reads the bucket holds: the burst it lets through at once. */
export const PROFILE_READ_BURST = 600;

/**
 * The share one process takes when Redis cannot count for every task. Half:
 * the service runs two tasks, so they keep the whole budget between them, and
 * at its most (four) twice that, 5,700 in 15 minutes, still under the limit.
 * A Redis outage is also when every page misses the cache.
 */
export const PROFILE_READ_SHARE_WITHOUT_REDIS = 0.5;

const KEY = 'webshell:profile-read-bucket:v1';
/** An idle bucket expires; an absent bucket is a full one. */
const BUCKET_TTL_MS = 10 * 60 * 1000;

/**
 * Take one token if one is there; 1 when taken, 0 otherwise. Redis `TIME` is
 * the clock, so tasks with skewed clocks share one refill schedule, and the
 * check and the take are one step.
 */
const TAKE_TOKEN_SCRIPT = `
local capacity = tonumber(ARGV[1])
local refill = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1]) or capacity
local ts = tonumber(state[2]) or now
tokens = math.min(capacity, tokens + math.max(0, now - ts) * refill)
local taken = 0
if tokens >= 1 then
  tokens = tokens - 1
  taken = 1
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], ttl)
return taken
`;

/** The budget is spent for now: the read was not sent. */
export class ProfileReadBudgetSpentError extends Error {
  constructor() {
    super('Profile read budget spent');
    this.name = 'ProfileReadBudgetSpentError';
  }
}

/** This process's own bucket, used only while Redis cannot count. */
const local = { tokens: Number.NaN, at: 0 };

/** One token from a bucket of `capacity` refilled at `perMs`, as the script does. */
export function takeToken(
  bucket: { tokens: number; at: number },
  now: number,
  capacity: number,
  perMs: number,
): boolean {
  const tokens = Number.isNaN(bucket.tokens)
    ? capacity
    : Math.min(capacity, bucket.tokens + Math.max(0, now - bucket.at) * perMs);
  bucket.at = now;
  if (tokens >= 1) {
    bucket.tokens = tokens - 1;
    return true;
  }
  bucket.tokens = tokens;
  return false;
}

/**
 * Take one read from the budget. True when it may be sent. Never throws:
 * without a Redis answer the process keeps to its own share.
 */
export async function drawProfileRead(now: number = Date.now()): Promise<boolean> {
  const client = getRedisClient();
  try {
    // Null when Redis is not ready or the connection failed (reported once to
    // the client supervisor); anything else unexpected is logged below.
    const taken = await withRedisFallback<unknown>(
      client,
      () =>
        client.eval(TAKE_TOKEN_SCRIPT, {
          keys: [KEY],
          arguments: [
            String(PROFILE_READ_BURST),
            String(PROFILE_READS_PER_SECOND / 1000),
            String(BUCKET_TTL_MS),
          ],
        }),
      null,
      'webshell:profile-read-budget',
    );
    if (taken !== null) return Number(taken) === 1;
  } catch (error) {
    logger.warn('[webShell] Profile read budget could not be counted', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
  }
  return takeToken(
    local,
    now,
    PROFILE_READ_BURST * PROFILE_READ_SHARE_WITHOUT_REDIS,
    (PROFILE_READS_PER_SECOND * PROFILE_READ_SHARE_WITHOUT_REDIS) / 1000,
  );
}

/** Test seam: refill the process's own bucket. */
export function resetProfileReadBudgetForTests(): void {
  local.tokens = Number.NaN;
  local.at = 0;
}
