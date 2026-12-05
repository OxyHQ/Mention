/**
 * One-shot: ask Clarity to index the links of posts that were stored before
 * every storage route warmed them, newest first.
 *
 * Every NEW post is warmed at store time (`services/posts/postEnrichment`), and an
 * older one is warmed the first time anybody reads it (hydration enqueues the
 * crawl). This fills in the rest, so an old post's link card does not wait for
 * its first reader.
 *
 * It uses the SAME function the storage routes use ({@link
 * warmClarityDocumentsForPosts}), so what counts as a previewable link cannot
 * drift from the live path. A link Clarity already has costs nothing: `resolve`
 * answers from its documents and enqueues no crawl.
 *
 * GENTLE BY CONSTRUCTION. Clarity has one crawl queue that new posts share, and
 * a bulk enqueue once held its `active_crawls` lock for twenty minutes and
 * stalled every Mention preview. So the run is small and slow: `--batch-posts`
 * posts (at most ~4 links each) per call, `--pause-ms` between calls, and at most
 * `--max-posts` posts per run. Re-run to continue: pass `--before` (the
 * `createdAt` the previous run printed as `resumeBefore`).
 *
 * SAFETY: `--dry-run` defaults to true and only counts; a live run needs
 * `--confirm=backfillClarityLinks`.
 *
 *   bun packages/backend/dist/src/scripts/backfillClarityLinks.js
 *   bun packages/backend/dist/src/scripts/backfillClarityLinks.js --dry-run=false \
 *     --confirm=backfillClarityLinks
 */

import { and, desc, eq, gte, lt } from 'drizzle-orm';
import { findPostRecords } from '../db/posts/postRepository';
import { connectPostgres } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { warmClarityDocumentsForPosts } from '../services/posts/postEnrichment/clarityDocumentStep';
import { chronoKeyset } from '../utils/chronoCursor';
import { logger } from '../utils/logger';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';
import { sleep } from '../utils/sleep';

const SCRIPT_NAME = 'backfillClarityLinks';

export interface ClarityLinksBackfillResult {
  scanned: number;
  /** `createdAt` of the oldest post reached, to resume from with `--before`. */
  resumeBefore: string | null;
}

export async function backfillClarityLinks(
  opts: {
    dryRun?: boolean;
    days?: number;
    batchPosts?: number;
    pauseMs?: number;
    maxPosts?: number;
    before?: Date;
  } = {},
): Promise<ClarityLinksBackfillResult> {
  const dryRun = opts.dryRun ?? true;
  const batchPosts = opts.batchPosts ?? 25;
  const pauseMs = opts.pauseMs ?? 6_000;
  const maxPosts = opts.maxPosts ?? 5_000;
  const since = new Date(Date.now() - (opts.days ?? 30) * 24 * 60 * 60 * 1000);

  let scanned = 0;
  let cursor: { createdAt: Date; id: string } | null = null;
  let resumeBefore: Date | undefined = opts.before;

  while (scanned < maxPosts) {
    const where = and(
      eq(posts.hasLinks, true),
      gte(posts.createdAt, since),
      resumeBefore && !cursor ? lt(posts.createdAt, resumeBefore) : undefined,
      cursor ? chronoKeyset(posts, cursor) : undefined,
    );
    const rows = await findPostRecords(where, {
      orderBy: [desc(posts.createdAt), desc(posts.id)],
      limit: Math.min(batchPosts, maxPosts - scanned),
    });
    if (rows.length === 0) break;

    if (!dryRun) {
      await warmClarityDocumentsForPosts(rows.map((row) => ({ id: row.id, content: row.content })));
    }
    scanned += rows.length;
    const last = rows[rows.length - 1];
    cursor = { createdAt: last.createdAt, id: last.id };
    resumeBefore = last.createdAt;

    if (scanned % (batchPosts * 20) === 0) {
      logger.info(`[${SCRIPT_NAME}] progress`, {
        scanned,
        resumeBefore: resumeBefore.toISOString(),
      });
    }
    if (!dryRun && pauseMs > 0) await sleep(pauseMs);
  }

  const result = { scanned, resumeBefore: resumeBefore?.toISOString() ?? null };
  logger.info(`[${SCRIPT_NAME}] complete`, { dryRun, ...result });
  return result;
}

function positiveNumber(raw: string | undefined): number | undefined {
  const value = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

async function main(): Promise<void> {
  const args = parseScriptArgs([
    'dry-run',
    'before',
    'days',
    'batch-posts',
    'pause-ms',
    'max-posts',
  ]);
  const dryRun = booleanArg('dry-run', args['dry-run'], true);
  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun });
  await connectPostgres();
  const before = args.before ? new Date(args.before) : undefined;
  logger.info(`[${SCRIPT_NAME}] starting`, { dryRun });
  await backfillClarityLinks({
    dryRun,
    days: positiveNumber(args.days),
    batchPosts: positiveNumber(args['batch-posts']),
    pauseMs: positiveNumber(args['pause-ms']),
    maxPosts: positiveNumber(args['max-posts']),
    before: before && !Number.isNaN(before.getTime()) ? before : undefined,
  });
}

if (require.main === module) {
  main()
    .then(async () => {
      await closeAdminScriptResources();
      process.exit(0);
    })
    .catch(async (error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources().catch(() => undefined);
      process.exit(1);
    });
}
