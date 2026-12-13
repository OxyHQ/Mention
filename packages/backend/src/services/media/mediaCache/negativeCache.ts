import { createHash } from 'node:crypto';
import { createCache } from '../../../utils/cache';

/**
 * Negative cache for the `/media/proxy` endpoint (and, under its own keys, `/media/poster`).
 *
 * Remote fediverse media is frequently deleted, access-restricted, or
 * hotlink-protected — the upstream answers 403/404/410. Without a memo, the SAME
 * dead URL is re-fetched on every feed render (a 30s-bounded round trip each
 * time), inflating both latency and error volume. This module records a
 * short-lived "this URL is known-bad" marker in the EXISTING Redis/Valkey
 * connection so a subsequent request short-circuits to 404 without touching the
 * network.
 *
 * Design constraints:
 *  - Storage and the fail-open contract come from the shared {@link createCache}
 *    primitive. When Redis is unavailable (no `REDIS_URL`, or the server is
 *    down) every operation degrades to a no-op: the proxy behaves exactly as it
 *    did before this module existed, just without memoing.
 *  - Only CLIENT-class failures (4xx) and hard CONNECTION failures are cached.
 *    Genuine upstream 5xx are NEVER cached — they may be transient.
 *  - Connection failures use a SHORTER TTL than 4xx because a remote host being
 *    momentarily unreachable is more likely to recover than a deleted asset.
 */

/** Redis key prefix for negative-cache markers (mirrors the `rl:` convention). */
const NEGATIVE_CACHE_PREFIX = 'mediaproxy:neg:';

/**
 * The same memo for `/media/poster`, under keys of its own: a video whose frame
 * cannot be taken (not a video, no decodable frame in its prefix, a dead or slow
 * source) may still stream through the proxy, so the two never share a marker.
 * Without it every viewer of such a video paid the whole attempt again (a prefix
 * download and an ffmpeg pass, up to the poster's 20 s deadline) and waited for
 * it: the app's poster requests timed out.
 */
const POSTER_NEGATIVE_CACHE_PREFIX = 'mediaposter:neg:';

/**
 * TTL for a client-class (4xx) negative result. A deleted/forbidden asset is
 * unlikely to come back soon, but we keep the window short so a re-published or
 * re-permissioned asset recovers within ~10 minutes without operator action.
 */
const CLIENT_ERROR_TTL_SECONDS = 10 * 60;

/**
 * TTL for a connection-failure negative result. Kept deliberately short because
 * connection failures are often transient (remote restart, brief network blip);
 * we don't want a momentary outage to suppress a healthy URL for long.
 */
const CONNECTION_ERROR_TTL_SECONDS = 60;

/** Kind of failure being memoized — controls the TTL applied. */
export type NegativeCacheKind = 'client-error' | 'connection-error';

/**
 * The KEY is the signal here, so reads are existence checks and the stored
 * value is only a diagnostic marker naming the failure kind. The instance TTL
 * is the 4xx one; a connection failure overrides it per write.
 */
const cache = createCache({
  name: 'MediaProxyNegativeCache',
  ttlSeconds: CLIENT_ERROR_TTL_SECONDS,
});

const posterCache = createCache({
  name: 'MediaPosterNegativeCache',
  ttlSeconds: CLIENT_ERROR_TTL_SECONDS,
});

/**
 * Derive the Redis key for a remote media URL. We hash the URL (SHA-256) rather
 * than embedding it raw so the key length is bounded and the (potentially long,
 * signed) upstream URL is not stored verbatim in Redis.
 */
function keyFor(remoteUrl: string, prefix = NEGATIVE_CACHE_PREFIX): string {
  const hash = createHash('sha256').update(remoteUrl).digest('hex');
  return `${prefix}${hash}`;
}

function ttlFor(kind: NegativeCacheKind): number {
  return kind === 'connection-error' ? CONNECTION_ERROR_TTL_SECONDS : CLIENT_ERROR_TTL_SECONDS;
}

/**
 * Return `true` when `remoteUrl` is currently marked as known-bad, so the caller
 * can short-circuit to 404 without an upstream fetch. Degrades to `false` (cache
 * miss) whenever Redis is unavailable, so the proxy still attempts the fetch.
 */
export async function isNegativelyCached(remoteUrl: string): Promise<boolean> {
  return cache.has(keyFor(remoteUrl));
}

/**
 * Record `remoteUrl` as known-bad with a TTL chosen by failure `kind`. A failure
 * to write must never break the proxy response, so any error degrades to a no-op
 * (logged — not silently swallowed).
 */
export async function markNegativelyCached(
  remoteUrl: string,
  kind: NegativeCacheKind,
): Promise<void> {
  // setEx applies the TTL atomically so a crash can't leave a permanent
  // negative entry behind.
  await cache.set(keyFor(remoteUrl), kind, { ttlSeconds: ttlFor(kind) });
}

/** Whether `/media/poster` already failed for `remoteUrl` within its TTL: answer 404 at once. */
export async function isPosterNegativelyCached(remoteUrl: string): Promise<boolean> {
  return posterCache.has(keyFor(remoteUrl, POSTER_NEGATIVE_CACHE_PREFIX));
}

/**
 * Record that no poster could be taken from `remoteUrl`: `client-error` for a
 * lasting answer (not a video, refused, gone, no frame in the prefix),
 * `connection-error` for one that may pass (unreachable, too slow).
 */
export async function markPosterNegativelyCached(
  remoteUrl: string,
  kind: NegativeCacheKind,
): Promise<void> {
  await posterCache.set(keyFor(remoteUrl, POSTER_NEGATIVE_CACHE_PREFIX), kind, {
    ttlSeconds: ttlFor(kind),
  });
}
