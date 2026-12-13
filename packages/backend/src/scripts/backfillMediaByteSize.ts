/**
 * One-shot: copy each media row's 32-bit `size_bytes` into `byte_size`, in
 * short keyset batches, so the legacy column can be dropped. Idempotent; reads
 * fall back to the legacy column until it has run.
 *
 *   bun packages/backend/dist/src/scripts/backfillMediaByteSize.js [--dry-run] --confirm=backfillMediaByteSize
 */
import { parseArgs } from 'node:util';
import { sql } from 'drizzle-orm';
import { connectPostgres, getDb } from '../db/postgres';
import { postMedia, postVariantMedia } from '../db/schema/postContent';
import { logger } from '../utils/logger';
import { sleep } from '../utils/sleep';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';

const BATCH_SIZE = 5_000;
/** Between two batches, so the writes do not crowd out the service's own. */
const BATCH_PAUSE_MS = 200;

export async function backfillMediaByteSize(
  options: { dryRun?: boolean; batchSize?: number; pauseMs?: number } = {},
): Promise<{ postMedia: number; postVariantMedia: number }> {
  const batchSize = options.batchSize ?? BATCH_SIZE;
  const copied = { postMedia: 0, postVariantMedia: 0 };
  for (const [name, table] of [
    ['postMedia', postMedia],
    ['postVariantMedia', postVariantMedia],
  ] as const) {
    let after = '';
    for (;;) {
      // The next page of ids, then one statement over that range: each batch
      // costs the same however far the sweep has got.
      const [page] = await getDb().execute<{ last: string | null; pending: string | number }>(sql`
        select max(id) as last,
          count(*) filter (where byte_size is null and size_bytes is not null) as pending
        from (select id, byte_size, size_bytes from ${table} where id > ${after}
              order by id limit ${batchSize}) as page
      `);
      if (!page?.last) break;
      const pending = Number(page.pending);
      if (pending > 0 && !options.dryRun) {
        await getDb().execute(sql`
          update ${table} set byte_size = size_bytes
          where id > ${after} and id <= ${page.last}
            and byte_size is null and size_bytes is not null
        `);
        await sleep(options.pauseMs ?? BATCH_PAUSE_MS);
      }
      copied[name] += pending;
      after = page.last;
    }
    logger.info('[backfillMediaByteSize] table done', { table: name, rows: copied[name] });
  }
  return copied;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { 'dry-run': { type: 'boolean', default: false }, confirm: { type: 'string' } },
  });
  try {
    assertAdminMutationAllowed({ scriptName: 'backfillMediaByteSize', dryRun: values['dry-run'] });
    await connectPostgres();
    const copied = await backfillMediaByteSize({ dryRun: values['dry-run'] });
    logger.info('[backfillMediaByteSize] complete', { dryRun: values['dry-run'], ...copied });
  } finally {
    await closeAdminScriptResources();
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      logger.error('[backfillMediaByteSize] failed', error);
      process.exit(1);
    });
}
