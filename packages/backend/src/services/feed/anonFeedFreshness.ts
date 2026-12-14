import { isTopicSlug } from '../moderation/contentClassification/taxonomy';
import { RANKED_SESSION_TTL_MS } from '../../mtn/feed/RankedFeedSession';

/**
 * How long a shared anonymous feed page counts as FRESH: the anon feed is shared,
 * so this collapses a burst of anonymous requests into one recompute, while new
 * posts still appear within ~1 minute. Kept apart from `anonFeedCache` so the
 * controller can ask for a descriptor's window without importing the cache.
 */
export const ANON_FRESH_MS = 45 * 1000;

/**
 * How long an Explore page counts as fresh. Its build reads ~45,000 heap blocks
 * (23 s of I/O on 2026-11-25, EXPLAIN ANALYZE on production), and at 45 s that
 * was one such build per language every 45 s on a database sitting at its EBS
 * I/O ceiling: up to about a fifth of its ~4,700 read IOPS if none of it is
 * cached, for a page whose score halves over 24 hours and cannot be told apart
 * from one five minutes older.
 */
const EXPLORE_FRESH_MS = 5 * 60 * 1000;

/**
 * How long a photos page counts as fresh: its trending pool is itself kept for
 * five minutes (`TRENDING_PHOTO_POOL_TTL_MS`), so a page rebuilt sooner would be
 * built from the same pool.
 */
const PHOTOS_FRESH_MS = 5 * 60 * 1000;

/** The freshness window of the anonymous page of `descriptor`. */
export function anonFreshMsFor(descriptor: string): number {
  if (descriptor === 'explore') return EXPLORE_FRESH_MS;
  return descriptor === 'photos' ? PHOTOS_FRESH_MS : ANON_FRESH_MS;
}

/**
 * How long a page is KEPT after it stops being fresh, to be served while one
 * build refreshes it. A build is the whole gather-rank-hydrate pipeline: on the
 * Explore feed it scores a day of posts and runs 4 to 15 s against a 15 s
 * statement timeout, so an entry that simply vanished after 45 s sent every
 * reader that arrived next into a build of their own, and a loaded database
 * answered those with 503s. A stale page is a shared page a minute or so old;
 * a 503 is nothing.
 */
export const ANON_KEEP_SECONDS = 15 * 60;

/**
 * How long Explore's FIRST page is kept: one score half-life.
 *
 * Fifteen minutes is not enough for it. With the shared database out of EBS I/O
 * balance (2026-11-26 and 27, `EBSIOBalance%` 0 for most of the day) a cold
 * Explore build took 15 to 45 s, past the app's 15 s request timeout, and the
 * leader's warm-up failed and rested. Any language nobody had read in the last
 * 15 minutes then had no page at all: the reader saw skeletons and nothing else
 * (the browser release gate failed on exactly that, blocking every merge). Kept
 * for a day, such a reader is answered at once with the last page built, re-
 * authorized on read like every cached page, while one request rebuilds it.
 *
 * Past the feed session's lifetime it is served without its continuation
 * (`anonFeedCache.readStale`, {@link ANON_CONTINUATION_LIFETIME_MS}).
 *
 * Only the first page: a later page is keyed on its cursor, which belongs to one
 * reader's scroll session and is never asked for again once that session ends.
 */
const EXPLORE_FIRST_PAGE_KEEP_SECONDS = 24 * 60 * 60;

/**
 * How old a kept page may be and still offer its next page. A first page's
 * cursor names a ranked feed session that lives {@link RANKED_SESSION_TTL_MS}
 * from the build, so past that its next page answers 410. Five minutes short of
 * it, so a reader who is handed the page still has time to scroll.
 */
export const ANON_CONTINUATION_LIFETIME_MS = RANKED_SESSION_TTL_MS - 5 * 60 * 1000;

// Only bounded catalogue topics. Arbitrary registry slugs and deep cursor
// pages must not multiply the number of long-lived cache keys.
export function isCatalogueTopicHead(descriptor: string, cursor: string | undefined): boolean {
  return (
    !cursor && descriptor.startsWith('topic|') && isTopicSlug(descriptor.slice('topic|'.length))
  );
}

/** How long the anonymous page of `descriptor` at `cursor` is kept, in seconds. */
export function anonKeepSecondsFor(
  descriptor: string,
  cursor: string | undefined,
  itemCount?: number,
): number {
  // A cold language window can time out before finding any posts. Let the
  // next request retry after the same brief pause as the language index.
  // Nonempty pages keep the normal freshness and per-read authorization.
  if (isCatalogueTopicHead(descriptor, cursor)) return itemCount === 0 ? 15 : 60 * 60;
  return descriptor === 'explore' && !cursor ? EXPLORE_FIRST_PAGE_KEEP_SECONDS : ANON_KEEP_SECONDS;
}
