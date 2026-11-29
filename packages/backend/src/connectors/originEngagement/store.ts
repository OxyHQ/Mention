/**
 * The totals an imported post has ON ITS OWN NETWORK, kept for DISPLAY, and
 * every Redis key this feature owns.
 *
 * `posts.stats_*` count records Mention holds: a `likes` row, a repost post, a
 * reply post. For an imported post those exist only for the accounts known here,
 * so the counters are a small fraction of what the post's own network shows, and
 * they stay what they are: ranking, search floors, popular feeds, insights and
 * reconciliation read them and nothing here writes them.
 *
 * What the origin reports lives in Redis, apart from those columns, and is
 * applied only where a count is shown: `shown = max(stored, origin)`, never a
 * sum. Popularity elsewhere therefore changes no ordering in Mention.
 *
 * ## The Redis is shared, so everything here is bounded FLEET-WIDE
 *
 * The cache Redis serves many applications. Nothing below depends on how many
 * tasks run: the request budgets, the backoffs and the number of live keys are
 * all decided inside Redis, by one script per read.
 *
 * - One key per post holds both the claim (when a read was last started) and
 *   what was read. It lives {@link SNAPSHOT_TTL_MS} from the claim; storing the
 *   answer does not extend it, and nothing creates it but a claim.
 * - A claim spends the allowance of {@link CLAIMS_PER_HOUR}. A key alive now was
 *   claimed within the last 24 h, which touches at most 25 allowance windows, so
 *   at most {@link MAX_LIVE_POST_KEYS} post keys exist at once.
 * - Worst case: 25,000 post keys of at most {@link BYTES_PER_POST_KEY} each
 *   (`originEngagementStore.redis.test.ts` measures the largest record with
 *   `MEMORY USAGE`) is 9.6 MB. A backoff key needs a request, at most 31 a
 *   minute fleet-wide, and lives at most 6 h: 11,160 keys of at most 160 B is
 *   1.8 MB. The allowance and rate keys are a few dozen.
 *   {@link WORST_CASE_BYTES} rounds the whole feature up to 12 MB.
 *
 * Fail-closed for reading remote totals (no Redis, no request) and fail-soft for
 * showing them (no snapshot, the stored counter shows).
 */

import { config } from '../../config';
import { createCache } from '../../utils/cache';
import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';
import { withRedisDeadline } from '../../utils/redisHelpers';

export type OriginNetwork = 'bluesky' | 'x' | 'activitypub';

/** What an origin reports. A number it does not publish is absent, never zero. */
export interface OriginCounts {
  likes?: number;
  reposts?: number;
  replies?: number;
  quotes?: number;
}

export interface OriginSnapshot extends OriginCounts {
  network: OriginNetwork;
  /** Epoch ms of the successful read. */
  fetchedAt: number;
}

/** What one post's key says: when a read was last started, and what was read. */
export interface OriginRecord {
  attemptedAt: number;
  snapshot?: OriginSnapshot;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The life of a post's key, from the claim that wrote it. */
export const SNAPSHOT_TTL_MS = DAY_MS;
/** Reads that may be started, fleet-wide, in one allowance window. */
export const CLAIMS_PER_HOUR = 1_000;
const ALLOWANCE_WINDOW_MS = HOUR_MS;
/** The windows a live key can have been claimed in, times the allowance. */
export const MAX_LIVE_POST_KEYS = CLAIMS_PER_HOUR * (SNAPSHOT_TTL_MS / ALLOWANCE_WINDOW_MS + 1);
/** Upper bound of one post key in Redis, name, value and expiry included. */
export const BYTES_PER_POST_KEY = 384;
/** Upper bound of everything this feature keeps in Redis. */
export const WORST_CASE_BYTES = 12 * 1024 * 1024;

/** Remote requests per minute, FLEET-WIDE, by the network a host serves. */
export const REQUESTS_PER_MINUTE: Readonly<
  Record<OriginNetwork, { perHost: number; perNetwork: number }>
> = {
  /** One AppView; each request covers up to 25 posts. */
  bluesky: { perHost: 6, perNetwork: 6 },
  /** FxTwitter, which the timeline reads also use. */
  x: { perHost: 5, perNetwork: 5 },
  /** Any one server, and all of them together. */
  activitypub: { perHost: 4, perNetwork: 20 },
};
const RATE_WINDOW_MS = MINUTE_MS;

/** The operator's switch. Off, which is the default, nothing here touches Redis or a remote. */
export function originEngagementEnabled(): boolean {
  return config.originEngagement.enabled;
}

/** A young post's totals still move; an old one is read once a day. */
export function refreshIntervalMs(createdAt: number, now = Date.now()): number {
  const age = now - createdAt;
  if (age < DAY_MS) return HOUR_MS;
  if (age < 7 * DAY_MS) return 6 * HOUR_MS;
  return DAY_MS;
}

const PREFIX = 'engagement:origin:v2';
export const originKeys = {
  post: (postId: string) => `${PREFIX}:post:${postId}`,
  backoff: (host: string) => `${PREFIX}:backoff:${host}`,
  hostRate: (host: string) => `${PREFIX}:rate:host:${host}`,
  networkRate: (network: OriginNetwork) => `${PREFIX}:rate:network:${network}`,
  allowance: `${PREFIX}:allowance`,
};

/** The stored form of {@link OriginRecord}, short because there are many. */
interface StoredRecord extends OriginCounts {
  a: number;
  f?: number;
  n?: OriginNetwork;
}

const reader = createCache({ name: 'OriginEngagement', ttlSeconds: SNAPSHOT_TTL_MS / 1_000 });

/** The records of these posts, in one round trip; a miss is absent. */
export async function readOriginRecords(
  postIds: readonly string[],
): Promise<Map<string, OriginRecord>> {
  const found = new Map<string, OriginRecord>();
  if (postIds.length === 0) return found;
  const values = await reader.getMany<StoredRecord>(postIds.map(originKeys.post));
  values.forEach((value, index) => {
    if (!value) return;
    const { a, f, n, ...counts } = value;
    found.set(postIds[index], {
      attemptedAt: a,
      ...(f !== undefined && n ? { snapshot: { ...counts, network: n, fetchedAt: f } } : {}),
    });
  });
  return found;
}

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
 * post's own interval are checked and taken in ONE step, so nothing is spent on
 * a read that does not happen and no post is claimed without a request to make.
 *
 * KEYS: backoff, host rate, network rate, allowance, then one per post.
 * ARGV: now, per-host limit, per-network limit, allowance, key TTL, rate window,
 * allowance window, then one interval per post.
 * Returns the status, then the 0-based positions of the claimed posts.
 */
const CLAIM_SCRIPT = `
if redis.call('exists', KEYS[1]) == 1 then return {'backoff'} end
if tonumber(redis.call('get', KEYS[2]) or '0') >= tonumber(ARGV[2]) then return {'host-rate'} end
if tonumber(redis.call('get', KEYS[3]) or '0') >= tonumber(ARGV[3]) then return {'network-rate'} end
local now = tonumber(ARGV[1])
local free = tonumber(ARGV[4]) - tonumber(redis.call('get', KEYS[4]) or '0')
local claimed = {'ok'}
for i = 5, #KEYS do
  local raw = redis.call('get', KEYS[i])
  local record = raw and cjson.decode(raw) or {}
  if (not record.a) or now - record.a >= tonumber(ARGV[i + 3]) then
    if free <= 0 then
      if #claimed == 1 then return {'allowance'} end
      break
    end
    record.a = now
    redis.call('set', KEYS[i], cjson.encode(record), 'PX', ARGV[5])
    free = free - 1
    claimed[#claimed + 1] = tostring(i - 5)
  end
end
if #claimed > 1 then
  local function spend(key, amount, window)
    if redis.call('incrby', key, amount) == amount then redis.call('pexpire', key, window) end
  end
  spend(KEYS[2], 1, ARGV[6])
  spend(KEYS[3], 1, ARGV[6])
  spend(KEYS[4], #claimed - 1, ARGV[7])
end
return claimed
`;

type OriginRefusal = 'backoff' | 'host-rate' | 'network-rate' | 'allowance' | 'unavailable';

export type OriginClaim =
  /** `claimed` indexes into the posts asked for; empty when none was due. */
  { status: 'ok'; claimed: number[]; claimedAt: number } | { status: OriginRefusal };

export async function claimOriginReads(input: {
  network: OriginNetwork;
  host: string;
  posts: ReadonlyArray<{ postId: string; intervalMs: number }>;
}): Promise<OriginClaim> {
  const { network, host, posts } = input;
  const now = Date.now();
  const limits = REQUESTS_PER_MINUTE[network];
  const reply = await evaluate(
    CLAIM_SCRIPT,
    [
      originKeys.backoff(host),
      originKeys.hostRate(host),
      originKeys.networkRate(network),
      originKeys.allowance,
      ...posts.map((post) => originKeys.post(post.postId)),
    ],
    [
      now,
      limits.perHost,
      limits.perNetwork,
      CLAIMS_PER_HOUR,
      SNAPSHOT_TTL_MS,
      RATE_WINDOW_MS,
      ALLOWANCE_WINDOW_MS,
      ...posts.map((post) => post.intervalMs),
    ].map(String),
  );
  if (!Array.isArray(reply)) return { status: 'unavailable' };
  const [status, ...positions] = reply.map(String);
  if (status === 'ok') return { status, claimed: positions.map(Number), claimedAt: now };
  return { status: status as OriginRefusal };
}

/**
 * Give claims back after a failure that says nothing about the posts. A post
 * that was never read loses its key and returns its share of the allowance; one
 * with earlier totals keeps them and is due again.
 *
 * KEYS: allowance, then one per post. ARGV: the claim's time.
 */
const RELEASE_SCRIPT = `
local removed = 0
for i = 2, #KEYS do
  local raw = redis.call('get', KEYS[i])
  if raw then
    local record = cjson.decode(raw)
    if record.a == tonumber(ARGV[1]) then
      if record.f then
        record.a = record.f
        redis.call('set', KEYS[i], cjson.encode(record), 'KEEPTTL')
      else
        redis.call('del', KEYS[i])
        removed = removed + 1
      end
    end
  end
end
local used = tonumber(redis.call('get', KEYS[1]) or '0')
if removed > 0 and used > 0 then redis.call('decrby', KEYS[1], math.min(removed, used)) end
return removed
`;

export async function releaseOriginClaims(
  postIds: readonly string[],
  claimedAt: number,
): Promise<void> {
  await evaluate(
    RELEASE_SCRIPT,
    [originKeys.allowance, ...postIds.map(originKeys.post)],
    [String(claimedAt)],
  );
}

/**
 * Store what was read, under the claim's key and expiry. A key that is gone is
 * not recreated: only a claim, which spends allowance, may add one.
 */
const WRITE_SCRIPT = `
local raw = redis.call('get', KEYS[1])
if not raw then return 0 end
local record = cjson.decode(ARGV[1])
record.a = cjson.decode(raw).a
redis.call('set', KEYS[1], cjson.encode(record), 'KEEPTTL')
return 1
`;

export async function writeOriginSnapshot(postId: string, snapshot: OriginSnapshot): Promise<void> {
  const { network, fetchedAt, ...counts } = snapshot;
  const record: Omit<StoredRecord, 'a'> = { ...counts, n: network, f: fetchedAt };
  await evaluate(WRITE_SCRIPT, [originKeys.post(postId)], [JSON.stringify(record)]);
}

/**
 * Move a held ActivityPub total by what Mention just sent that origin (a like, a
 * repost, or their undo), so the same number answers the action, a reload and
 * the live room. The next read replaces it with the origin's own.
 */
const ADJUST_SCRIPT = `
local raw = redis.call('get', KEYS[1])
if not raw then return 0 end
local record = cjson.decode(raw)
if record.n ~= 'activitypub' or not record[ARGV[1]] then return 0 end
record[ARGV[1]] = math.max(0, record[ARGV[1]] + tonumber(ARGV[2]))
redis.call('set', KEYS[1], cjson.encode(record), 'KEEPTTL')
return 1
`;

export async function adjustOriginCount(
  postId: string,
  field: 'likes' | 'reposts',
  delta: 1 | -1,
): Promise<void> {
  await evaluate(ADJUST_SCRIPT, [originKeys.post(postId)], [field, String(delta)]);
}

/** Leave a host alone, in every process, for `seconds`. */
export async function backOffOriginHost(host: string, seconds: number): Promise<void> {
  await evaluate(
    "return redis.call('set', KEYS[1], '1', 'EX', ARGV[1])",
    [originKeys.backoff(host)],
    [String(Math.ceil(seconds))],
  );
}

/**
 * Whether what a person does here reaches the origin, and so belongs inside its
 * total. Mention delivers likes and reposts over ActivityPub; it sends nothing
 * to Bluesky or X.
 */
export function originReceivesMentionEngagement(network: OriginNetwork): boolean {
  return network === 'activitypub';
}

/**
 * The count to show one reader: the stored one, or the origin's when larger. The
 * ONE formula the post DTO and the vote response share, so they cannot disagree.
 *
 * On a network Mention sends nothing to, the reader's own like or repost is
 * added to the origin's total, which cannot hold it. An ActivityPub total is
 * adjusted when the action is sent ({@link adjustOriginCount}) instead.
 */
export function shownOriginCount(
  stored: number,
  snapshot: OriginSnapshot | undefined,
  field: keyof OriginCounts,
  viewerEngaged = false,
): number {
  const origin = snapshot?.[field];
  if (!snapshot || origin === undefined) return stored;
  const own = viewerEngaged && !originReceivesMentionEngagement(snapshot.network);
  return Math.max(stored, origin + (own ? 1 : 0));
}

/**
 * The count a whole room can be sent, or `undefined` when no single number is
 * right for all of it: where each reader's own like or repost is added on top of
 * the origin's total, a stored counter at or below that total changes nothing
 * for anybody, and sending the total would take their own off their screen.
 */
export function roomOriginCount(
  stored: number,
  snapshot: OriginSnapshot,
  field: 'likes' | 'reposts' | 'replies',
): number | undefined {
  const origin = snapshot[field];
  if (origin === undefined) return stored;
  if (field === 'replies' || originReceivesMentionEngagement(snapshot.network)) {
    return Math.max(stored, origin);
  }
  return stored > origin ? stored : undefined;
}
