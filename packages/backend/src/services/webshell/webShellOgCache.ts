/**
 * Redis-backed resolution cache for the public web shell (`/@handle`,
 * `/p/:id`).
 *
 * Deep-link resolution is EXPENSIVE — a profile fetch to Oxy or a full post
 * hydration — and most of it is only needed for crawlers/unfurlers (real browsers
 * boot the SPA, which set their own meta on hydration). This cache lets a caller
 * pay that cost at most once per short window: entries are served fresh from
 * Redis, served STALE while a background refresh runs (stale-while-revalidate),
 * and resolved inline only on a genuine cold miss. Concurrent misses for the same
 * key share a single in-flight resolution.
 *
 * All of that — the SWR envelope, the single-flight, the TTL'd write and the
 * fail-open contract — is the shared {@link createCache} primitive. What stays
 * here is the policy: the key namespace, the three TTLs, and the decision that
 * an unresolved entity is cached NEGATIVELY while a FAILED resolution is not
 * cached at all.
 *
 * Generic in what it caches because the profile fetch answers more than one
 * question from one payload — the OG card, and the page's first frame and
 * layout. Caching the payload rather than the rendered OG is what keeps that a
 * single fetch.
 *
 * Callers may retain fail-open behavior or request rethrowing so an SEO route
 * can distinguish a dependency outage (503) from entity absence (404).
 */
import { createCache } from '../../utils/cache';
import { logger } from '../../utils/logger';

/**
 * Namespaced, versioned key prefix so a shape change can be rolled without stale
 * reads. Bumped to `v2` when the `profile:` key started holding the raw Oxy
 * profile payload instead of the rendered OG.
 */
const OG_CACHE_PREFIX = 'webshell:og:v2:';
/** Age below which a cached entry is served as-is, with no background refresh. */
const OG_FRESH_TTL_MS = 5 * 60 * 1000;
/** Redis lifetime of a RESOLVED entry — past OG_FRESH it is served stale + refreshed. */
const OG_TTL_SECONDS = 60 * 60;
/**
 * Shorter lifetime for a resolved-null entry (unknown entity) so a real entity
 * self-heals quickly once it exists AND a crawler storm on a bad URL cannot
 * repeatedly hammer the database/Oxy.
 */
const OG_NEGATIVE_TTL_SECONDS = 60;

const cache = createCache({
  name: 'webShellOgCache',
  ttlSeconds: OG_TTL_SECONDS,
  staleAfterMs: OG_FRESH_TTL_MS,
});

/**
 * Return a resolved deep-link payload, backed by the Redis SWR cache. A fresh
 * entry is served immediately; a stale one is served immediately while it
 * refreshes in the background; a cold miss resolves inline via `fetchFn` (so a
 * crawler always gets tags) and populates the cache. `cacheKey` should be a stable
 * per-entity key (e.g. `profile:<handle>` / `post:<id>`).
 *
 * A resolution that FAILS is never cached: the error propagates out of the
 * primitive (which writes nothing) and is absorbed here as "no tags", so the
 * next request retries instead of serving a minute of manufactured absence.
 */
export async function getShellCached<T>(
  cacheKey: string,
  fetchFn: () => Promise<T | null>,
  options: { rethrow?: boolean } = {},
): Promise<T | null> {
  try {
    return await cache.getOrCompute<T | null>(OG_CACHE_PREFIX + cacheKey, fetchFn, {
      ttlSecondsFor: (value) => (value ? OG_TTL_SECONDS : OG_NEGATIVE_TTL_SECONDS),
    });
  } catch (error) {
    logger.debug('[webShellOgCache] resolution failed', error);
    if (options.rethrow) throw error;
    return null;
  }
}

/**
 * Whether an entry for `cacheKey` is held, fresh or stale, without computing
 * anything. False when Redis cannot say (fail-open, as a miss).
 */
export async function hasShellCached(cacheKey: string): Promise<boolean> {
  return cache.has(OG_CACHE_PREFIX + cacheKey);
}

/**
 * The cache key of a post's OG card, shared by the page that fills it and the
 * edge purge that evicts it. Bump the version when the card's shape changes.
 */
export function postOgCacheKey(postId: string): string {
  return `post:semantic-v4:${postId}`;
}

/** The cache key of a profile page's card, by handle (case does not name another person: `/@Nate` and `/@nate` are one entry). */
export function profileOgCacheKey(handle: string): string {
  return `profile:${handle.trim().toLowerCase()}`;
}

/** The cache key of a profile's facts (its counts and layout), by Oxy id. */
export function profileFactsCacheKey(oxyUserId: string): string {
  return `profile-facts:v3:${oxyUserId}`;
}

/**
 * Forget these profile pages' cards and facts. An erased account, a renamed handle or an edited bio changes what the page says; the
 * card outlives the edge's copy (5 minutes fresh, an hour stale), so purging the edge alone would refill it from the OLD card.
 */
export async function invalidateProfileOgCards(
  handles: readonly string[],
  oxyUserIds: readonly string[] = [],
): Promise<void> {
  const keys = [
    ...handles.map((handle) => OG_CACHE_PREFIX + profileOgCacheKey(handle)),
    ...oxyUserIds.map((id) => OG_CACHE_PREFIX + profileFactsCacheKey(id)),
  ];
  if (keys.length === 0) return;
  await cache.delete(keys);
}

/**
 * The cache key of a post's video facts (`videoPage.ts`), which its watch,
 * clips and player pages and its oEmbed document are drawn from. Evicted with
 * the post's card.
 */
export function videoFactsCacheKey(postId: string): string {
  return `video:v1:${postId}`;
}

/**
 * Forget these posts' cards. An edit changes what the card says, and the card
 * outlives the edge entry (5 minutes fresh, an hour stale), so purging the edge
 * alone would refill it from the OLD card.
 */
export async function invalidatePostOgCards(postIds: readonly string[]): Promise<void> {
  if (postIds.length === 0) return;
  await cache.delete(
    postIds.flatMap((postId) => [
      OG_CACHE_PREFIX + postOgCacheKey(postId),
      OG_CACHE_PREFIX + videoFactsCacheKey(postId),
    ]),
  );
}
