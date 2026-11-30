/**
 * The one rule every writer of a federation-media-cache file id follows, so
 * that a cache file is never deleted while a Mention record holds it — with no
 * gap between "nothing holds it" and the delete.
 *
 * ## Why a lock, and why it is held across the Oxy call
 *
 * Oxy keeps one cache file per content hash, so a cache upload of bytes Oxy
 * already has returns the EXISTING file's id, and another entry (or a GIF, or a
 * post showing one) may already name it. "Nothing else holds this file" is a
 * fact about Mention's database, and the delete is an HTTP call to Oxy: no SQL
 * statement can contain both. So the deleter and every recorder serialize on
 * the file instead:
 *
 *  - The DELETER ({@link releaseCacheFiles}: the eviction job, the worker's
 *    cleanup, the blocked-domain purge) runs ONE transaction per entry: take
 *    `pg_advisory_xact_lock` for each file (`lockMediaFiles`, key
 *    `federated-media:<id>`, sorted), ask the holders lookup excluding only
 *    the rows it is letting go, call `DELETE /assets/service/cache/:id` for
 *    each unheld file WHILE STILL HOLDING the locks, write its own row change,
 *    and commit. A delete that fails rolls the transaction back.
 *  - The RECORDER ({@link recordCachedMedia}, the worker marking an entry
 *    `cached`) takes the same locks in its own transaction, asks Oxy whether
 *    the files are still live, and only then writes the ids.
 *  - The post insert and the banner write already take the same lock for every
 *    media id they store (`findGoneFederatedMedia`, `assertFederatedMediaUsable`),
 *    so a post copying a cache file id is serialized the same way.
 *
 * Whoever gets the lock first wins, in both orders. The recorder first: it
 * commits its row, and the deleter's holders lookup (run after it acquires the
 * lock) sees it and keeps the file. The deleter first: it deletes and commits,
 * and the recorder, once it gets the lock, finds the file gone in Oxy and does
 * not record it (the worker backs off and uploads again; the new upload is a
 * new file). The liveness question exists because the recorder learned the id
 * BEFORE taking the lock (the upload returned it), so waiting alone is not
 * enough.
 *
 * ## Bounds
 *
 * Each transaction sets `lock_timeout` (5 s), `statement_timeout` (10 s) and
 * `idle_in_transaction_session_timeout` (60 s, the time spent waiting on Oxy);
 * the Oxy delete itself is bounded at 20 s. At most one connection per
 * concurrent eviction (3) and worker entry (3) is held across an Oxy call.
 *
 * Advisory transaction locks and `set_config(..., true)` are transaction
 * scoped, so they hold through a pooler in transaction mode (PlanetScale's
 * PgBouncer): the whole transaction runs on one server connection, and both
 * end at commit or rollback. `federated_media_deletions` already relies on the
 * same lock.
 */

import { sqlStateOf } from '@oxy.so/db';
import { sql } from 'drizzle-orm';
import { findHeldCacheFileIds } from '../../../db/federation/mediaCacheHolders';
import {
  type CachedMediaFacts,
  markMediaCacheCached,
} from '../../../db/federation/mediaCacheRepository';
import { lockMediaFiles } from '../../../db/federation/mediaDeletionRepository';
import { type DatabaseOrTransaction, getDb } from '../../../db/postgres';
import {
  deleteCachedMedia,
  findLiveCacheFiles,
  isAbsentFromCacheNamespace,
  isMediaStoreThrottled,
} from './oxyMediaStore';

const LOCK_TIMEOUT_MS = 5_000;
const STATEMENT_TIMEOUT_MS = 10_000;
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

/** Bound on one Oxy delete made while the file's lock is held. */
export const GUARDED_DELETE_TIMEOUT_MS = 20_000;

/** SQLSTATE `lock_not_available`: `lock_timeout` expired waiting for a file's lock. */
const LOCK_NOT_AVAILABLE = '55P03';

async function boundTransaction(tx: DatabaseOrTransaction): Promise<void> {
  await tx.execute(sql`select
    set_config('lock_timeout', ${String(LOCK_TIMEOUT_MS)}, true),
    set_config('statement_timeout', ${String(STATEMENT_TIMEOUT_MS)}, true),
    set_config('idle_in_transaction_session_timeout', ${String(IDLE_IN_TRANSACTION_TIMEOUT_MS)}, true)`);
}

/** True for an error that is a file's lock not being free in time: retry later. */
export function isCacheFileLockBusy(error: unknown): boolean {
  return sqlStateOf(error) === LOCK_NOT_AVAILABLE;
}

function distinctIds(fileIds: readonly (string | null | undefined)[]): string[] {
  return [
    ...new Set(fileIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
  ];
}

export type CacheFileRelease =
  /** Committed: `deleted` are gone from Oxy (or were already), `kept` another record holds. */
  | { outcome: 'released'; deleted: string[]; kept: string[] }
  /** `claim` declined (the row changed under the sweep): nothing done. */
  | { outcome: 'skipped' }
  /** A delete failed; rolled back, so the caller's row still names the files. */
  | { outcome: 'failed'; reason: unknown }
  /** Oxy's write budget is spent; rolled back. */
  | { outcome: 'budget-spent' };

export interface ReleaseCacheFilesOptions {
  /**
   * The cache entries letting go of these files. Their own hold does not
   * count; every other holder does.
   */
  excludeRemoteUrls?: readonly string[];
  /**
   * The caller's own row change, run in the same transaction after the locks
   * and before the holders lookup; `false` skips the release (and rolls back).
   */
  claim?: (tx: DatabaseOrTransaction) => Promise<boolean>;
  /** Transport seam (tests): the Oxy delete. */
  deleteFile?: (fileId: string) => Promise<void>;
}

class ReleaseRolledBack extends Error {
  readonly release: CacheFileRelease;
  constructor(release: CacheFileRelease) {
    super('cache file release rolled back');
    this.release = release;
  }
}

const defaultDelete = (fileId: string) =>
  deleteCachedMedia(fileId, { timeoutMs: GUARDED_DELETE_TIMEOUT_MS });

/**
 * Delete the cache files no other Mention record holds, gap-free against every
 * recorder (see the module header). A file another record holds is KEPT: it
 * stays with that holder, and once that one lets go it is un-held and Oxy's
 * retention collects it.
 *
 * Throws only for a database failure (including {@link isCacheFileLockBusy});
 * an Oxy refusal is an outcome.
 */
export async function releaseCacheFiles(
  fileIds: readonly (string | null | undefined)[],
  options: ReleaseCacheFilesOptions = {},
): Promise<CacheFileRelease> {
  const ids = distinctIds(fileIds);
  const deleteFile = options.deleteFile ?? defaultDelete;
  try {
    return await getDb().transaction(async (tx) => {
      await boundTransaction(tx);
      await lockMediaFiles(tx, ids);
      if (options.claim && !(await options.claim(tx))) {
        throw new ReleaseRolledBack({ outcome: 'skipped' });
      }
      const held = await findHeldCacheFileIds(tx, ids, {
        excludeRemoteUrls: options.excludeRemoteUrls,
      });
      const toDelete = ids.filter((id) => !held.has(id));
      const results = await Promise.allSettled(toDelete.map((id) => deleteFile(id)));
      const failed = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected' && !isAbsentFromCacheNamespace(result.reason),
      );
      if (failed.some((result) => isMediaStoreThrottled(result.reason))) {
        throw new ReleaseRolledBack({ outcome: 'budget-spent' });
      }
      if (failed.length > 0) {
        throw new ReleaseRolledBack({ outcome: 'failed', reason: failed[0].reason });
      }
      return {
        outcome: 'released' as const,
        deleted: toDelete,
        kept: ids.filter((id) => held.has(id)),
      };
    });
  } catch (error) {
    if (error instanceof ReleaseRolledBack) return error.release;
    throw error;
  }
}

/** The recorder found a file deleted before it could record it. Transient: upload again. */
export class CachedFileGoneError extends Error {
  readonly fileIds: string[];
  constructor(fileIds: string[]) {
    super('A cache file was deleted before its entry could record it; it will be uploaded again');
    this.name = 'CachedFileGoneError';
    this.fileIds = fileIds;
  }
}

export interface RecordCachedMediaOptions {
  /** Transport seam (tests): which of these files Oxy still has live. */
  liveFiles?: (fileIds: readonly string[]) => Promise<Set<string>>;
}

/**
 * Mark `remoteUrl` cached with these files, under the files' locks and only
 * if Oxy still has them (see the module header). Throws
 * {@link CachedFileGoneError} when a file was deleted meanwhile, and whatever
 * the liveness check throws when Oxy cannot answer: in both cases nothing is
 * recorded.
 */
export async function recordCachedMedia(
  remoteUrl: string,
  facts: CachedMediaFacts,
  options: RecordCachedMediaOptions = {},
): Promise<void> {
  const ids = distinctIds([facts.oxyFileId, facts.posterFileId]);
  const liveFiles = options.liveFiles ?? findLiveCacheFiles;
  await getDb().transaction(async (tx) => {
    await boundTransaction(tx);
    await lockMediaFiles(tx, ids);
    const live = await liveFiles(ids);
    const gone = ids.filter((id) => !live.has(id));
    if (gone.length > 0) throw new CachedFileGoneError(gone);
    await markMediaCacheCached(remoteUrl, facts, tx);
  });
}
