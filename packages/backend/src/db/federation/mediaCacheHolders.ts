/**
 * Which Oxy federation-media-cache files Mention still HOLDS: a record that
 * keeps the file id and would break if the object disappeared.
 *
 * Two readers, and they must agree, which is why it is one function:
 *
 *  - Oxy's holders query (`files.holders_query`, `routes/oxyFileEvents.routes.ts`).
 *    Oxy's retention removes a `__federation_media_cache__` file only when
 *    Mention does not hold it; it has no TTL of its own. Over-reporting "held"
 *    is safe (the file stays until the eviction job releases it);
 *    under-reporting deletes something Mention still shows.
 *  - The eviction job (`services/media/mediaCache/evictionJob.ts`) and the
 *    worker's cleanup, before they delete a cache file: Oxy keeps ONE cache row
 *    per content hash, so two cache entries (or a cache entry and a GIF) can
 *    share a file id, and deleting it for one would break the other.
 *
 * ## The holders
 *
 *  - `federated_media_cache.oxy_file_id` and `.poster_file_id` of every row that
 *    is not `evicted` — the cache's own files (`uploadCachedMedia`, the only
 *    upload into the cache namespace). Eviction clears both ids, so an evicted
 *    row never holds. Partial indexes `federated_media_cache_oxy_file_id_idx` /
 *    `_poster_file_id_idx` (migration 0154).
 *  - Every entity of the Oxy file reference registry
 *    (`db/oxyFiles/fileReferenceEntities.ts`, the one definition of "Mention
 *    uses this file"): post media and variant media, GIF library files, profile
 *    banners, federated video posters, resumes, report evidence and membership
 *    media. Of these, only GIF files written before the library moved to
 *    application files (`gifs.storage = 'federation_cache'`) and the posts that
 *    show them are KNOWN to name cache files; the others are durable uploads
 *    (`uploadFederatedMedia`, person or application files). They are included
 *    anyway, because before oxy#1444 an upload of bytes Oxy already held could
 *    come back as another namespace's file id, and asking costs one indexed
 *    `= any(...)` lookup each.
 *
 * Not holders: `federated_media_deletions` (files Mention has asked Oxy to
 * delete — wanting it gone is the opposite of holding it), and
 * `gif_cache_file_retirements` (old GIF cache files the move owes a delete; a
 * post still naming one is caught by the post holder).
 */

import { sql } from 'drizzle-orm';
import { FILE_REFERENCE_ENTITIES } from '../oxyFiles/fileReferenceEntities';
import type { DatabaseOrTransaction } from '../postgres';

export interface CacheFileHoldersOptions {
  /**
   * Cache entries (by `remote_url`) whose OWN hold does not count — the entries
   * being evicted, asking whether anything ELSE holds their files.
   */
  excludeRemoteUrls?: readonly string[];
}

/** Of `fileIds`, the ones a non-evicted `federated_media_cache` row holds. */
async function heldByCacheRows(
  db: DatabaseOrTransaction,
  fileIds: readonly string[],
  excludeRemoteUrls: readonly string[],
): Promise<Set<string>> {
  const ids = sql.param([...fileIds]);
  const exclude =
    excludeRemoteUrls.length > 0
      ? sql`and remote_url <> all(${sql.param([...excludeRemoteUrls])}::text[])`
      : sql``;
  const rows = [
    ...(await db.execute<{ id: string }>(sql`
      select oxy_file_id as id from federated_media_cache
        where oxy_file_id = any(${ids}::text[]) and state <> 'evicted' ${exclude}
      union
      select poster_file_id from federated_media_cache
        where poster_file_id = any(${ids}::text[]) and state <> 'evicted' ${exclude}
    `)),
  ];
  return new Set(rows.map((row) => row.id));
}

/**
 * Of `fileIds`, every one some Mention record holds (see the module header).
 * Batched: one indexed lookup per holder kind, whatever the number of ids.
 */
export async function findHeldCacheFileIds(
  db: DatabaseOrTransaction,
  fileIds: readonly string[],
  options: CacheFileHoldersOptions = {},
): Promise<Set<string>> {
  const ids = [...new Set(fileIds.filter((id) => typeof id === 'string' && id.length > 0))];
  const held = new Set<string>();
  if (ids.length === 0) return held;

  for (const id of await heldByCacheRows(db, ids, options.excludeRemoteUrls ?? [])) held.add(id);

  for (const entity of FILE_REFERENCE_ENTITIES) {
    const remaining = ids.filter((id) => !held.has(id));
    if (remaining.length === 0) break;
    for (const id of await entity.filesInUse(db, remaining)) held.add(id);
  }
  return held;
}
