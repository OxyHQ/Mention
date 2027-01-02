/**
 * One-shot: the posts written on Mention that Stage A classified under the current
 * ruleset but that were stored as `pending` become `baseline`, the status that
 * says so.
 *
 * WHY. Every ingest path ran the deterministic classifier and stamped `pending`
 * ("waiting for the AI stage"), and the AI stage is off in production. So no post
 * ever reached a status Boost accepts (`promotion/eligibility.ts`). Writers now
 * stamp `baseline` (`baselineClassificationRecord`); this corrects the rows they
 * had already written. It derives nothing: a row is touched only when its stored
 * `classification_version` proves the current ruleset judged it, so no check is
 * skipped. A row without that version (a repost, a catalog film) is left alone.
 *
 * NATIVE POSTS ONLY. The federated archive is 17 million rows with 37 indexes, on
 * an instance at its IOPS ceiling; rewriting it for a status is not worth that.
 * Federated posts that arrive from now on are `baseline` like any other.
 *
 * SAFETY: dry run by default; a write needs `--confirm=backfillBaselineStatus`.
 * The candidates are read once, then written by primary key in small batches, each
 * re-checking the condition, so an edit meanwhile wins. Idempotent.
 *
 *   bun packages/backend/dist/src/scripts/backfillBaselineStatus.js
 *   bun packages/backend/dist/src/scripts/backfillBaselineStatus.js --dry-run=false \
 *     --confirm=backfillBaselineStatus
 */

import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { BASELINE_CLASSIFIER_VERSION } from '../services/moderation/BaselineContentClassifier';
import { invalidate as invalidatePostDetailCache } from '../services/posts/postDetailCache';
import { logger } from '../utils/logger';
import { sleep } from '../utils/sleep';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';

const SCRIPT_NAME = 'backfillBaselineStatus';

/** Rows written per statement. */
const BATCH_SIZE = 200;

/** Rest between statements of a CLI run, so the request path keeps its I/O. */
const PAUSE_MS = 200;

const mislabelled = (): SQL | undefined =>
  and(
    eq(posts.classificationStatus, 'pending'),
    eq(posts.classificationVersion, BASELINE_CLASSIFIER_VERSION),
    isNull(posts.federationActivityId),
    isNull(posts.federationActorUri),
  );

export interface BaselineStatusBackfillResult {
  /** Native posts judged by the current ruleset and stored as `pending`. */
  candidates: number;
  /** Of those, the ones now `baseline` (always 0 on a dry run). */
  updated: number;
}

/** The backfill itself; the caller owns the connection. `postIds` bounds it (the suites). */
export async function backfillBaselineStatus(
  opts: { dryRun?: boolean; pauseMs?: number; postIds?: readonly string[] } = {},
): Promise<BaselineStatusBackfillResult> {
  const db = getDb();
  const ids = (
    await db
      .select({ id: posts.id })
      .from(posts)
      .where(and(mislabelled(), opts.postIds ? inArray(posts.id, [...opts.postIds]) : undefined))
  ).map((row) => row.id);
  const result: BaselineStatusBackfillResult = { candidates: ids.length, updated: 0 };
  if (opts.dryRun ?? true) return result;

  for (let start = 0; start < ids.length; start += BATCH_SIZE) {
    if (start > 0 && opts.pauseMs) await sleep(opts.pauseMs);
    const written = await db
      .update(posts)
      // The post did not change, so neither does its modification time.
      .set({ classificationStatus: 'baseline', updatedAt: sql`${posts.updatedAt}` })
      .where(and(mislabelled(), inArray(posts.id, ids.slice(start, start + BATCH_SIZE))))
      .returning({ id: posts.id });
    result.updated += written.length;
    await Promise.all(written.map((row) => invalidatePostDetailCache(row.id)));
  }
  return result;
}

async function main(): Promise<void> {
  const args = parseScriptArgs(['dry-run']);
  const dryRun = booleanArg('dry-run', args['dry-run'], true);
  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun });
  try {
    await connectPostgres();
    const result = await backfillBaselineStatus({ dryRun, pauseMs: PAUSE_MS });
    logger.info(`[${SCRIPT_NAME}] complete`, { dryRun, ...result });
  } finally {
    await closeAdminScriptResources();
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, error);
      process.exit(1);
    });
}
