import { findHeldCacheFileIds } from '../../../db/federation/mediaCacheHolders';
import {
  findEvictableMediaCacheEntries,
  markMediaCacheEvicted,
  type MediaCacheEvictionCandidate,
} from '../../../db/federation/mediaCacheRepository';
import { getDb } from '../../../db/postgres';
import { logger } from '../../../utils/logger';
import { sleep } from '../../../utils/sleep';
import {
  MEDIA_CACHE_EVICTION_BATCH_SIZE,
  MEDIA_CACHE_EVICTION_CONCURRENCY,
  MEDIA_CACHE_EVICTION_DELETES_PER_MINUTE,
  MEDIA_CACHE_EVICTION_ENABLED,
  MEDIA_CACHE_EVICTION_RUN_BUDGET_MS,
  MEDIA_CACHE_TTL_MS,
} from './constants';
import {
  deleteCachedMedia,
  isAbsentFromCacheNamespace,
  isMediaCacheEnabled,
  isMediaStoreThrottled,
} from './oxyMediaStore';

/**
 * A bounded description of why a delete failed, for the warn below.
 *
 * `OxyMediaStoreRequestError` carries the HTTP status, which is what decides the
 * answer: a 403 means the credential, a 5xx means wait (a 404 or a
 * not-a-cache-object 403 never reaches here — see `isAbsentFromCacheNamespace`).
 * The fields are read
 * defensively because a rejection here can also be a plain SDK object, for which
 * `String(error)` prints `[object Object]`.
 */
function describeDeleteFailure(error: unknown): Record<string, unknown> {
  if (typeof error !== 'object' || error === null) return { reason: String(error) };
  const fields = error as { message?: unknown; statusCode?: unknown; status?: unknown };
  const status =
    typeof fields.statusCode === 'number'
      ? fields.statusCode
      : typeof fields.status === 'number'
        ? fields.status
        : undefined;
  return {
    reason:
      typeof fields.message === 'string' && fields.message.length > 0
        ? fields.message.slice(0, 300)
        : 'unknown failure',
    ...(status !== undefined ? { status } : {}),
  };
}

/** The ids an entry's eviction would release, the video's poster included. */
function fileIdsOf(candidate: MediaCacheEvictionCandidate): string[] {
  return [candidate.oxyFileId, candidate.posterFileId].filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
}

/**
 * Delete the Oxy object(s) for one idle entry and transition it to `evicted`,
 * KEEPING the row (file ids cleared) so a future access re-caches it.
 *
 * ## An evicted entry always releases its file
 *
 * Once a row is `evicted` with its ids cleared, each file it named is in one of
 * two states, and no third:
 *
 *  1. DELETED here (`DELETE /assets/service/cache/:id`), or already absent from
 *     the cache namespace (a 404, or a durable file a pre-oxy#1444 dedupe handed
 *     back — nothing of the cache's is left behind it, and retrying it would be
 *     refused forever); or
 *  2. NOT DELETED because another Mention record still holds it (`heldElsewhere`:
 *     Oxy keeps one cache row per content hash, so another cache entry, a GIF or
 *     a post can name the same file). Deleting it would break that record; the
 *     file stays with its other holder, and when that one lets go it is un-held,
 *     and Oxy's retention collects it (it removes the cache files Mention's
 *     holders query does not report).
 *
 * A delete that FAILS leaves the row `cached` (no `evicted` while bytes may still
 * be in S3) and the next sweep retries it. If the row does end up `evicted` with
 * its file still in Oxy — a delete that succeeded at Oxy but failed on the way
 * back, a crash between the two writes — the file is an orphan that nothing
 * holds, and Oxy's retention collects it. That is the design now: an orphan is
 * cleaned up, a file deleted under a live holder is not.
 */
async function evictOne(
  candidate: MediaCacheEvictionCandidate,
  heldElsewhere: ReadonlySet<string>,
): Promise<{ outcome: 'done' | 'budget-spent'; deletes: number }> {
  const fileIds = fileIdsOf(candidate).filter((id) => !heldElsewhere.has(id));

  // Delete every associated object first; only flip to `evicted` if all succeed.
  const results = await Promise.allSettled(fileIds.map((id) => deleteCachedMedia(id)));
  const failed = results.filter(
    (r): r is PromiseRejectedResult =>
      r.status === 'rejected' && !isAbsentFromCacheNamespace(r.reason),
  );
  if (failed.length > 0) {
    // A spent write budget is not this entry's failure, and it will be the next
    // entry's too — say so ONCE (the store logs the pause itself) and let the
    // sweep stop. The row stays `cached`, which is what the next sweep needs.
    if (failed.some((result) => isMediaStoreThrottled(result.reason))) {
      return { outcome: 'budget-spent', deletes: fileIds.length };
    }
    // The REASON, not just the count. Without it this line said only "something
    // failed" — and it said it for the same 50 rows on every sweep, so the one
    // question it needed to answer (is the object already gone, is the
    // credential refused, is Oxy down?) was the one it could not.
    logger.warn('[MediaCache] Eviction delete failed; leaving entry cached for retry', {
      remoteUrl: candidate.remoteUrl,
      failedCount: failed.length,
      ...describeDeleteFailure(failed[0].reason),
    });
    return { outcome: 'done', deletes: fileIds.length };
  }

  await markMediaCacheEvicted(candidate.remoteUrl);
  return { outcome: 'done', deletes: fileIds.length };
}

export interface EvictionRunOptions {
  /** Test seam for the pause between deletes. */
  pause?: (ms: number) => Promise<void>;
  /** Test seam for the clock the run budget is measured on. */
  now?: () => number;
}

/**
 * Evict `cached` entries idle past {@link MEDIA_CACHE_TTL_MS} from Oxy S3.
 *
 * Bounded and paced: at most {@link MEDIA_CACHE_EVICTION_BATCH_SIZE} entries,
 * {@link MEDIA_CACHE_EVICTION_CONCURRENCY} at a time, no faster than
 * {@link MEDIA_CACHE_EVICTION_DELETES_PER_MINUTE}, no longer than
 * {@link MEDIA_CACHE_EVICTION_RUN_BUDGET_MS}, and stopping on Oxy's write-budget
 * cooldown. Before each group's deletes, ONE batched lookup asks which of its
 * files another Mention record still holds. No-ops when the cache's write side
 * or the eviction job is switched off. Overlap-guarded by the scheduler.
 */
export async function runEvictionOnce(options: EvictionRunOptions = {}): Promise<void> {
  if (!isMediaCacheEnabled()) {
    logger.debug('[MediaCache] Eviction skipped — media cache disabled (blocked upstream)');
    return;
  }
  if (!MEDIA_CACHE_EVICTION_ENABLED) {
    logger.debug('[MediaCache] Eviction skipped — FEDERATION_MEDIA_CACHE_EVICTION_ENABLED=false');
    return;
  }
  const pause = options.pause ?? sleep;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const msPerDelete = 60_000 / MEDIA_CACHE_EVICTION_DELETES_PER_MINUTE;

  const cutoff = new Date(startedAt - MEDIA_CACHE_TTL_MS);
  const candidates = await findEvictableMediaCacheEntries(cutoff, MEDIA_CACHE_EVICTION_BATCH_SIZE);

  if (candidates.length === 0) return;

  logger.info(`[MediaCache] Evicting ${candidates.length} idle cached media entries`);

  let attempted = 0;
  for (let i = 0; i < candidates.length; i += MEDIA_CACHE_EVICTION_CONCURRENCY) {
    if (now() - startedAt >= MEDIA_CACHE_EVICTION_RUN_BUDGET_MS) {
      logger.info('[MediaCache] Eviction stopping at its run budget', {
        remaining: candidates.length - i,
      });
      return;
    }
    const groupStartedAt = now();
    const batch = candidates.slice(i, i + MEDIA_CACHE_EVICTION_CONCURRENCY);
    // Asked right before the deletes, so a holder that appeared since the
    // candidates were read is seen. The group's own rows do not count: they are
    // the ones letting go.
    const heldElsewhere = await findHeldCacheFileIds(getDb(), batch.flatMap(fileIdsOf), {
      excludeRemoteUrls: batch.map((candidate) => candidate.remoteUrl),
    });
    const settled = await Promise.allSettled(
      batch.map((candidate) => evictOne(candidate, heldElsewhere)),
    );

    // Every remaining delete this sweep would only buy another refusal: the
    // budget is per application and per window. Measured before this: 50
    // eviction deletes failing per sweep, every sweep, with a warn line each.
    if (
      settled.some(
        (result) => result.status === 'fulfilled' && result.value.outcome === 'budget-spent',
      )
    ) {
      logger.info('[MediaCache] Eviction stopping early; media-write budget spent', {
        remaining: candidates.length - (i + batch.length),
      });
      return;
    }

    const deletes = settled.reduce(
      (sum, result) => sum + (result.status === 'fulfilled' ? result.value.deletes : 0),
      0,
    );
    attempted += batch.length;
    // Pace: this group's deletes take at least their share of the minute.
    const wait = deletes * msPerDelete - (now() - groupStartedAt);
    if (wait > 0 && i + MEDIA_CACHE_EVICTION_CONCURRENCY < candidates.length) await pause(wait);
  }
  logger.debug('[MediaCache] Eviction run finished', { attempted });
}
