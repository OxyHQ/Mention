/**
 * A token bucket shared by every Mention task, for the public pages' reads of
 * Oxy: refilled at `perSecond`, holding at most `burst`. Each page that reads
 * Oxy on a cache miss draws from its own bucket (`profileReadBudget.ts`,
 * `postRenderBudget.ts`); why each is sized as it is lives beside it.
 *
 * The bucket is counted in Redis (Lua on Redis `TIME`, so the check and the
 * take are one step and tasks with skewed clocks share one refill schedule).
 * Without a Redis answer each process counts its own share of it instead.
 */
import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';

/** An idle bucket expires; an absent bucket is a full one. */
const BUCKET_TTL_MS = 10 * 60 * 1000;

/**
 * Take one token unless that would leave fewer than `floor` (ARGV[4]); 1 when
 * taken, 0 otherwise.
 */
const TAKE_TOKEN_SCRIPT = `
local capacity = tonumber(ARGV[1])
local refill = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local floor = tonumber(ARGV[4]) or 0
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1]) or capacity
local ts = tonumber(state[2]) or now
tokens = math.min(capacity, tokens + math.max(0, now - ts) * refill)
local taken = 0
if tokens - 1 >= floor then
  tokens = tokens - 1
  taken = 1
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], ttl)
return taken
`;

/**
 * One token from a bucket of `capacity` refilled at `perMs`, unless that would
 * leave fewer than `floor`, as the script does.
 */
export function takeToken(
  bucket: { tokens: number; at: number },
  now: number,
  capacity: number,
  perMs: number,
  floor = 0,
): boolean {
  const tokens = Number.isNaN(bucket.tokens)
    ? capacity
    : Math.min(capacity, bucket.tokens + Math.max(0, now - bucket.at) * perMs);
  bucket.at = now;
  if (tokens - 1 >= floor) {
    bucket.tokens = tokens - 1;
    return true;
  }
  bucket.tokens = tokens;
  return false;
}

export interface RenderBudgetConfig {
  /** Redis key of the shared bucket. */
  key: string;
  /** Tokens gained each second, across every task. */
  perSecond: number;
  /** Tokens the bucket holds: the burst it lets through at once. */
  burst: number;
  /** The share of the bucket one process keeps when Redis cannot count. */
  shareWithoutRedis: number;
  /**
   * Tokens only a `reserved` draw may take: an ordinary draw is refused while
   * the bucket holds this many or fewer. 0 (the default) reserves nothing.
   */
  reserve?: number;
}

export interface RenderBudget {
  /**
   * Take one token. True when the read may be sent. Never throws. A `reserved`
   * draw may also take the bucket's reserve.
   */
  draw(now?: number, options?: { reserved?: boolean }): Promise<boolean>;
  /** Test seam: refill the process's own bucket. */
  resetForTests(): void;
}

export function createRenderBudget(config: RenderBudgetConfig): RenderBudget {
  /** This process's own bucket, used only while Redis cannot count. */
  const local = { tokens: Number.NaN, at: 0 };
  return {
    async draw(now = Date.now(), options = {}) {
      const floor = options.reserved ? 0 : (config.reserve ?? 0);
      const client = getRedisClient();
      try {
        // Null when Redis is not ready or the connection failed (reported once
        // to the client supervisor); anything else unexpected is logged below.
        const taken = await withRedisFallback<unknown>(
          client,
          () =>
            client.eval(TAKE_TOKEN_SCRIPT, {
              keys: [config.key],
              arguments: [
                String(config.burst),
                String(config.perSecond / 1000),
                String(BUCKET_TTL_MS),
                String(floor),
              ],
            }),
          null,
          config.key,
        );
        if (taken !== null) return Number(taken) === 1;
      } catch (error) {
        logger.warn('[webShell] Render budget could not be counted', {
          budget: config.key,
          reason: error instanceof Error ? error.message : 'unknown',
        });
      }
      return takeToken(
        local,
        now,
        config.burst * config.shareWithoutRedis,
        (config.perSecond * config.shareWithoutRedis) / 1000,
        floor * config.shareWithoutRedis,
      );
    },
    resetForTests() {
      local.tokens = Number.NaN;
      local.at = 0;
    },
  };
}
