/**
 * The fleet-wide bounds of every on-demand origin read, the view refresh of
 * totals and the lists a person opens (`people.ts`), and every Redis key the
 * claims own.
 *
 * Totals live in Postgres (`post_origin_engagement`). Redis holds only who is
 * being read and how fast, because the cache Redis is small and serves many
 * applications. Nothing below depends on how many tasks run: the request budgets,
 * the backoffs and the number of live keys are all decided inside Redis, by one
 * script per read.
 *
 * - One key per post is the claim: "read recently". Its value is the claim's
 *   time and it expires when the post is due again, at most
 *   {@link MAX_CLAIM_TTL_MS} later.
 * - A claim spends the allowance of {@link CLAIMS_PER_HOUR}. A key alive now was
 *   claimed within the last 24 h, which touches at most 25 allowance windows, so
 *   at most {@link MAX_LIVE_POST_KEYS} post keys exist at once.
 * - Worst case: 25,000 post keys of at most {@link BYTES_PER_POST_KEY} each is
 *   5 MB (measured on Redis 7.4: 120 B by `MEMORY USAGE`
 *   (`limits.redis.test.ts`), and 25,000 of them grew `used_memory` by 4.7 MB,
 *   hash tables included). A backoff key needs a request, at most 68 a minute
 *   fleet-wide, and lives at most 6 h: 24,480 keys of at most 160 B is 3.9 MB.
 *   A list claim lives at most {@link MAX_CLAIM_TTL_MS} and spends
 *   {@link LIST_READS_PER_HOUR}: 15,000 keys of at most 200 B is 3 MB. The
 *   allowance and rate keys are a few dozen. {@link WORST_CASE_BYTES} rounds it
 *   all up to 12 MB. The cached list pages are bounded in `people.ts`.
 *
 * ## Two budgets, one pace
 *
 * The view refresh (`view`) and the lists a person opens (`list`) count their
 * requests on the SAME per-host and per-network counters and obey the same host
 * backoffs. Only the ceiling differs: a refresh stops at
 * {@link REQUESTS_PER_MINUTE}, a person waiting for a list at
 * {@link LIST_REQUESTS_PER_MINUTE}, which is therefore also the most any host is
 * ever sent in a minute. Each budget has its own hourly allowance.
 *
 * Fail-closed: without Redis, nothing is read.
 */

import type { PostOriginSource } from '../../db/schema/engagement';
import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';
import { withRedisDeadline } from '../../utils/redisHelpers';
import { config } from '../../config';
import { holdHost } from './hostHold';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The longest a claim lives (`refreshIntervalMs`'s longest). */
export const MAX_CLAIM_TTL_MS = 24 * HOUR_MS;
/** Reads that may be started, fleet-wide, in one allowance window. */
export const CLAIMS_PER_HOUR = 1_000;
const ALLOWANCE_WINDOW_MS = HOUR_MS;
/** The windows a live key can have been claimed in, times the allowance. */
export const MAX_LIVE_POST_KEYS = CLAIMS_PER_HOUR * (MAX_CLAIM_TTL_MS / ALLOWANCE_WINDOW_MS + 1);
/** Upper bound of one post key in Redis, name, value and expiry included. */
export const BYTES_PER_POST_KEY = 200;
/** Upper bound of everything the claims and backoffs keep in Redis. */
export const WORST_CASE_BYTES = 12 * 1024 * 1024;
/** List reads (one page, or one check of a post) started in one allowance window. */
export const LIST_READS_PER_HOUR = 600;

/** Remote requests per minute, FLEET-WIDE, by the network a host serves. */
export const REQUESTS_PER_MINUTE: Readonly<
  Record<PostOriginSource, { perHost: number; perNetwork: number }>
> = {
  /** One AppView; each request covers up to 25 posts. */
  atproto: { perHost: 6, perNetwork: 6 },
  /** FxTwitter, which the timeline reads also use. */
  x: { perHost: 5, perNetwork: 5 },
  /** Any one server, and all of them together. */
  activitypub: { perHost: 4, perNetwork: 20 },
};
/** The ceiling a list a person opened raises the same counters to. */
export const LIST_REQUESTS_PER_MINUTE: typeof REQUESTS_PER_MINUTE = {
  atproto: { perHost: 20, perNetwork: 20 },
  x: { perHost: 8, perNetwork: 8 },
  activitypub: { perHost: 10, perNetwork: 40 },
};
const RATE_WINDOW_MS = MINUTE_MS;

const PREFIX = 'engagement:origin:v3';
export const originKeys = {
  /**
   * A post's claim. A claim taken in `shadow` read nothing, so it is kept apart:
   * after the switch to `enforce` it holds nobody's first read back.
   */
  post: (postId: string) =>
    `${PREFIX}:${config.federation.originTotals === 'enforce' ? 'read' : 'shadow'}:${postId}`,
  backoff: (host: string) => `${PREFIX}:backoff:${host}`,
  hostRate: (host: string) => `${PREFIX}:rate:host:${host}`,
  networkRate: (source: PostOriginSource) => `${PREFIX}:rate:network:${source}`,
  allowance: `${PREFIX}:allowance`,
  /** The claim of one list page, or of one check of a post. */
  list: (id: string) => `${PREFIX}:list:${id}`,
  listAllowance: `${PREFIX}:allowance:list`,
};

/** Who is reading: see "Two budgets, one pace" above. */
export type OriginBudget = 'view' | 'list';

const BUDGETS = {
  view: {
    requestsPerMinute: REQUESTS_PER_MINUTE,
    perHour: CLAIMS_PER_HOUR,
    allowanceKey: originKeys.allowance,
    claimKey: originKeys.post,
  },
  list: {
    requestsPerMinute: LIST_REQUESTS_PER_MINUTE,
    perHour: LIST_READS_PER_HOUR,
    allowanceKey: originKeys.listAllowance,
    claimKey: originKeys.list,
  },
} as const;

/** One script on the shared client; `undefined` when Redis cannot answer. */
async function evaluate(script: string, keys: string[], values: string[]): Promise<unknown> {
  try {
    const client = getRedisClient();
    if (!client.isReady) return undefined;
    return await withRedisDeadline(() => client.eval(script, { keys, arguments: values }));
  } catch (error) {
    logger.debug('[OriginEngagement] Redis script failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * Start reads: the host's backoff, both request budgets, the allowance and each
 * post's own claim are checked and taken in ONE step, so nothing is spent on a
 * read that does not happen and no post is claimed without a request to make.
 *
 * KEYS: backoff, host rate, network rate, allowance, then one per post.
 * ARGV: now, per-host limit, per-network limit, allowance, rate window,
 * allowance window, then one interval per post.
 * Returns the status, then the 0-based positions of the claimed posts.
 */
const CLAIM_SCRIPT = `
if redis.call('exists', KEYS[1]) == 1 then return {'backoff'} end
if tonumber(redis.call('get', KEYS[2]) or '0') >= tonumber(ARGV[2]) then return {'host-rate'} end
if tonumber(redis.call('get', KEYS[3]) or '0') >= tonumber(ARGV[3]) then return {'network-rate'} end
local free = tonumber(ARGV[4]) - tonumber(redis.call('get', KEYS[4]) or '0')
local claimed = {'ok'}
for i = 5, #KEYS do
  if redis.call('exists', KEYS[i]) == 0 then
    if free <= 0 then
      if #claimed == 1 then return {'allowance'} end
      break
    end
    redis.call('set', KEYS[i], ARGV[1], 'PX', ARGV[i + 2])
    free = free - 1
    claimed[#claimed + 1] = tostring(i - 5)
  end
end
if #claimed > 1 then
  local function spend(key, amount, window)
    if redis.call('incrby', key, amount) == amount then redis.call('pexpire', key, window) end
  end
  spend(KEYS[2], 1, ARGV[5])
  spend(KEYS[3], 1, ARGV[5])
  spend(KEYS[4], #claimed - 1, ARGV[6])
end
return claimed
`;

export type OriginRefusal = 'backoff' | 'host-rate' | 'network-rate' | 'allowance' | 'unavailable';

export type OriginClaim =
  /** `claimed` indexes into the posts asked for; empty when none was due. */
  { status: 'ok'; claimed: number[]; claimedAt: number } | { status: OriginRefusal };

export async function claimOriginReads(input: {
  source: PostOriginSource;
  host: string;
  /** For the `list` budget, `postId` names the page or check being claimed. */
  posts: ReadonlyArray<{ postId: string; intervalMs: number }>;
  budget?: OriginBudget;
}): Promise<OriginClaim> {
  const { source, host, posts } = input;
  const now = Date.now();
  const budget = BUDGETS[input.budget ?? 'view'];
  const limits = budget.requestsPerMinute[source];
  const reply = await evaluate(
    CLAIM_SCRIPT,
    [
      originKeys.backoff(host),
      originKeys.hostRate(host),
      originKeys.networkRate(source),
      budget.allowanceKey,
      ...posts.map((post) => budget.claimKey(post.postId)),
    ],
    [
      now,
      limits.perHost,
      limits.perNetwork,
      budget.perHour,
      RATE_WINDOW_MS,
      ALLOWANCE_WINDOW_MS,
      ...posts.map((post) => Math.min(post.intervalMs, MAX_CLAIM_TTL_MS)),
    ].map(String),
  );
  if (!Array.isArray(reply)) return { status: 'unavailable' };
  const [status, ...positions] = reply.map(String);
  if (status === 'ok') return { status, claimed: positions.map(Number), claimedAt: now };
  return { status: status as OriginRefusal };
}

/**
 * Give claims back after a failure that says nothing about the posts: each is due
 * again and returns its share of the allowance.
 *
 * KEYS: allowance, then one per post. ARGV: the claim's time.
 */
const RELEASE_SCRIPT = `
local removed = 0
for i = 2, #KEYS do
  if redis.call('get', KEYS[i]) == ARGV[1] then
    redis.call('del', KEYS[i])
    removed = removed + 1
  end
end
local used = tonumber(redis.call('get', KEYS[1]) or '0')
if removed > 0 and used > 0 then redis.call('decrby', KEYS[1], math.min(removed, used)) end
return removed
`;

export async function releaseOriginClaims(
  postIds: readonly string[],
  claimedAt: number,
  budget: OriginBudget = 'view',
): Promise<void> {
  const { allowanceKey, claimKey } = BUDGETS[budget];
  await evaluate(
    RELEASE_SCRIPT,
    [allowanceKey, ...postIds.map((postId) => claimKey(postId))],
    [String(claimedAt)],
  );
}

/** Leave a host alone, in every process, for `seconds`. */
export async function backOffOriginHost(host: string, seconds: number): Promise<void> {
  // Held here too, in case Redis drops the key (`hostHold.ts`).
  holdHost(host, seconds);
  await evaluate(
    "return redis.call('set', KEYS[1], '1', 'EX', ARGV[1])",
    [originKeys.backoff(host)],
    [String(Math.ceil(seconds))],
  );
}
