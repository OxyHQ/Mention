import { sql } from 'drizzle-orm';
import { findHeldCacheFileIds } from '../../../db/federation/mediaCacheHolders';
import { getDb } from '../../../db/postgres';
import type { FileHoldersAnswer, FileHoldersQuery } from './fileHoldersQuery';

/**
 * Bound on the holders lookup: inside Oxy's 5 s, so a slow database answers 500
 * (Oxy keeps every file) instead of leaving the statements running after Oxy
 * gave up.
 */
const HOLDERS_STATEMENT_TIMEOUT_MS = 4000;

/**
 * Answer a verified holders query (`./fileHoldersQuery.ts`): of its ids, the
 * ones Mention holds (`db/federation/mediaCacheHolders.ts`), in the order Oxy
 * sent them. Read-only, on the primary — a replica a few seconds behind could
 * miss a file the worker has just recorded.
 */
export async function answerFileHoldersQuery(query: FileHoldersQuery): Promise<FileHoldersAnswer> {
  const held = await getDb().transaction(async (tx) => {
    await tx.execute(sql`set transaction read only`);
    await tx.execute(
      sql`select set_config('statement_timeout', ${String(HOLDERS_STATEMENT_TIMEOUT_MS)}, true)`,
    );
    return findHeldCacheFileIds(tx, query.fileIds);
  });
  return { held: query.fileIds.filter((id) => held.has(id)) };
}
