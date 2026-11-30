import {
  findEvictableMediaCacheEntries,
  markMediaCacheEvicted,
  type MediaCacheEvictionCandidate,
} from '../../../db/federation/mediaCacheRepository';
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
import { isCacheFileLockBusy, releaseCacheFiles } from './cacheFileGuard';
import { isMediaCacheEnabled } from './oxyMediaStore';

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

type EvictOutcome = { outcome: 'done' | 'budget-spent'; deletes: number };

/**
 * Delete the Oxy object(s) for one idle entry and transition it to `evicted`,
 * KEEPING the row (file ids cleared) so a future access re-caches it.
 *
 * ## An evicted entry always releases its file
 *
 * It is ONE transaction (`releaseCacheFiles`, `cacheFileGuard.ts`): the files'
 * locks, the row flipped to `evicted`, the holders lookup (every record but
 * this row), the Oxy delete of each file nothing else holds — the locks still
 * held — and commit. So once a row is `evicted` with its ids cleared, each file
 * it named was either
 *
 *  1. DELETED (`DELETE /assets/service/cache/:id`), or already absent from the
 *     cache namespace (a 404, or a durable file a pre-oxy#1444 dedupe handed
 *     back — nothing of the cache's is left behind it); or
 *  2. KEPT because another Mention record holds it (Oxy keeps one cache file
 *     per content hash, so another entry, a GIF or a post can name it). It
 *     stays with that holder; once that one lets go it is un-held, and Oxy's
 *     retention collects it (it removes the cache files Mention's holders query
 *     does not report).
 *
 * No recorder can start holding a file between the lookup and its delete: every
 * recorder takes the same lock. A delete that FAILS rolls the whole thing back:
 * the row stays `cached` and the next sweep retries. If the delete succeeded at
 * Oxy and the commit then failed, the row is still `cached` naming a gone file;
 * the next sweep's delete is a 404 and evicts it. If a row is `evicted` while
 * its file survives (a delete Oxy applied but answered as a failure we read as
 * absent, an operator's hand), the file is an orphan nothing holds, and Oxy's
 * retention collects it. That is the design: an orphan is cleaned up; a file
 * deleted under a live holder is not possible.
 */
async function evictOne(candidate: MediaCacheEvictionCandidate): Promise<EvictOutcome> {
  const fileIds = fileIdsOf(candidate);
  let release: Awaited<ReturnType<typeof releaseCacheFiles>>;
  try {
    release = await releaseCacheFiles(fileIds, {
      excludeRemoteUrls: [candidate.remoteUrl],
      claim: (tx) => markMediaCacheEvicted(candidate.remoteUrl, tx),
    });
  } catch (error) {
    // Another writer holds one of these files' locks past the lock timeout
    // (a recorder waiting on Oxy, another eviction of a shared file): this entry
    // waits for the next sweep. Any other database failure stops the run.
    if (!isCacheFileLockBusy(error)) throw error;
    logger.debug('[MediaCache] Eviction deferred; a file of this entry is locked', {
      remoteUrl: candidate.remoteUrl,
    });
    return { outcome: 'done', deletes: 0 };
  }

  switch (release.outcome) {
    case 'released':
      return { outcome: 'done', deletes: release.deleted.length };
    case 'skipped':
      return { outcome: 'done', deletes: 0 };
    case 'budget-spent':
      // A spent write budget is not this entry's failure, and it will be the
      // next entry's too — say so ONCE (the store logs the pause itself) and
      // let the sweep stop. The row stays `cached`, which is what the next
      // sweep needs.
      return { outcome: 'budget-spent', deletes: fileIds.length };
    case 'failed':
      // The REASON, not just the count. Without it this line said only
      // "something failed" — and it said it for the same 50 rows on every
      // sweep, so the one question it needed to answer (is the object already
      // gone, is the credential refused, is Oxy down?) was the one it could not.
      logger.warn('[MediaCache] Eviction delete failed; leaving entry cached for retry', {
        remoteUrl: candidate.remoteUrl,
        failedCount: 1,
        ...describeDeleteFailure(release.reason),
      });
      return { outcome: 'done', deletes: fileIds.length };
  }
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
 * cooldown. Each entry is one locked transaction (`evictOne`). No-ops when the cache's write side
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
    const settled = await Promise.allSettled(batch.map((candidate) => evictOne(candidate)));
    // A database failure (not a busy lock) stops the run; the scheduler logs it.
    const broken = settled.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (broken) throw broken.reason;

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
