/**
 * One-shot: store each rendition's entities (`post_content_variants.body_facets`, migration 0195) for the bodies
 * written before the column existed or rewritten without it, and recompute `posts.has_links` from the same scan.
 *
 * WHY. Every body gets its facets when it is written (`variantBodyColumns`), so a read serves `content.plainText` and
 * `content.facets` without scanning. The bodies written before migration 0195 have none; until this has filled them
 * they are scanned at read time, and once it has, that fallback goes. The same pass repairs `has_links`, whose meaning
 * widened with Clarity's link detector: a bare domain with a real TLD (`mention.org`) is a link now, so `filter:links`
 * finds the posts that carry one. The derivation is the write path's own (`postTextHasLink` over every rendition),
 * never a SQL twin of it, so the two cannot drift; this replaces `backfillPostHasLinks`, whose `~* 'https?://'` no
 * longer matched it.
 *
 * ONE RUN, ACROSS NIGHTS. The shared guard (`backfillThrottle`) runs batches only inside the off-peak UTC window
 * (01:00-07:00 by default) and sleeps outside it, so a single run started at any hour works through the table over as
 * many nights as it takes, and backs off when the database is slow. An applied run records where it got to after
 * every batch (`admin_script_cursors`, scope `renditions`): a run the guard stopped, or one that died, resumes there
 * when started again, and one that finished says so and does nothing. `--after-id` starts elsewhere; `--max-seconds`
 * bounds a run (exit 75, work left).
 *
 * `--dry-run-first` (with a write run): a whole dry pass first, under the same window, then the write run only if
 * its counts are sane (`bodyFacetsDryRunConcern`); otherwise nothing is written and the run exits 1.
 *
 * SAFETY:
 *  1. `--dry-run` defaults to true: it counts the renditions it would fill and the posts whose `has_links` would
 *     change, and writes nothing.
 *  2. A write run needs `--confirm=backfillBodyFacets` (`assertAdminMutationAllowed`).
 *  3. Each rendition is written only if its body is still the one read (`where body = <read>`), and only while its
 *     facets are still NULL, so a body edited meanwhile keeps what its own write stored.
 *  4. Counts come from what Postgres reports modifying (`returning`).
 *  5. Idempotent: a filled rendition leaves the candidate set and an agreeing post is not rewritten.
 *
 * Runnable as an ECS one-shot (`run-body-facets-backfill.yml`, which launches it and returns; its `report` mode
 * reads the task's progress):
 *   bun packages/backend/dist/src/scripts/backfillBodyFacets.js
 *   bun packages/backend/dist/src/scripts/backfillBodyFacets.js --dry-run=false --dry-run-first=true \
 *     --confirm=backfillBodyFacets
 */

import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { stripTextEntities, toStoredFacets } from '@mention/shared-types/textEntities';
import { connectPostgres, getDb } from '../db/postgres';
import { postContentVariants } from '../db/schema/postContent';
import { posts } from '../db/schema/posts';
import { logger } from '../utils/logger';
import { postTextHasLink } from '../utils/postSearchMetadata';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import {
  BACKFILL_THROTTLE_ARGS,
  type BackfillThrottle,
  backfillExitCode,
  createBackfillThrottle,
  EXIT_BACKFILL_STOPPED,
  fixedPauseThrottle,
} from './lib/backfillThrottle';
import { readAdminScriptCursor, recordAdminScriptCursor } from './lib/adminScriptCursor';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';

const SCRIPT_NAME = 'backfillBodyFacets';

/** Renditions read per batch. */
const BATCH_SIZE = 500;

/** Batches between progress lines. */
const PROGRESS_EVERY_BATCHES = 20;

/** Rest between batches of a CLI run, so the request path keeps its I/O. */
const PAUSE_MS = 100;

export interface BodyFacetsBackfillResult {
  /** Renditions with NULL facets the run reached. */
  scanned: number;
  /** Renditions whose facets were stored (always 0 on a dry run). */
  filled: number;
  /** Posts whose `has_links` disagreed with their renditions, among those reached. */
  hasLinksCandidates: number;
  /** Of those, the ones now carrying a link only a bare domain makes (none had `http(s)://`). */
  bareDomainOnly: number;
  /** Of those, the ones that would LOSE `has_links`. */
  hasLinksToFalse: number;
  /**
   * Of those, the ones whose bodies still hold `http(s)://` once their mention markup is set aside: a link the old
   * `https?://` test found that the scan does not. Expected near zero; many of them would mean the scan misses links.
   * (A federated mention kept as a link to its source profile, `[@@user](https://…)`, is a mention, not a link: those
   * are the expected losses.)
   */
  toFalseUnexplained: number;
  /** Posts whose `has_links` was rewritten (always 0 on a dry run). */
  hasLinksWritten: number;
  /** The run stopped at its deadline before the end: re-run with `--after-id=<resumeAfterId>`. */
  stopped: boolean;
  /** The last rendition id the run finished (empty before the first batch): where a re-run resumes. */
  resumeAfterId: string;
}

/**
 * The backfill itself. The CALLER owns the connection lifecycle, so a test can run it in-process against real rows.
 * `deadline` (epoch ms) stops it between batches.
 */
export async function backfillBodyFacets(
  opts: {
    dryRun?: boolean;
    afterId?: string;
    deadline?: number;
    throttle?: BackfillThrottle;
    /** Only these posts' renditions (the suites); every post when absent. */
    postIds?: readonly string[];
    /** Called after each batch with the last id finished and the renditions reached so far (the resume cursor). */
    onBatch?: (cursor: string, scanned: number) => Promise<unknown>;
  } = {},
): Promise<BodyFacetsBackfillResult> {
  const dryRun = opts.dryRun ?? true;
  const throttle = opts.throttle ?? fixedPauseThrottle(0);
  const db = getDb();
  const result: BodyFacetsBackfillResult = {
    scanned: 0,
    filled: 0,
    hasLinksCandidates: 0,
    bareDomainOnly: 0,
    hasLinksToFalse: 0,
    toFalseUnexplained: 0,
    hasLinksWritten: 0,
    stopped: false,
    resumeAfterId: opts.afterId ?? '',
  };
  let cursor = opts.afterId ?? '';
  let batches = 0;

  for (;;) {
    if (opts.deadline !== undefined && Date.now() >= opts.deadline) {
      result.stopped = true;
      break;
    }
    await throttle.beforeBatch({ scope: 'renditions', cursor, scanned: result.scanned });
    const rows = await db
      .select({
        id: postContentVariants.id,
        postId: postContentVariants.postId,
        body: postContentVariants.body,
      })
      .from(postContentVariants)
      .where(
        and(
          isNull(postContentVariants.bodyFacets),
          gt(postContentVariants.id, cursor),
          opts.postIds ? inArray(postContentVariants.postId, [...opts.postIds]) : undefined,
        ),
      )
      .orderBy(asc(postContentVariants.id))
      .limit(BATCH_SIZE);
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;
    result.scanned += rows.length;
    result.resumeAfterId = cursor;

    if (!dryRun) {
      const filled = await db
        .update(postContentVariants)
        .set({
          bodyFacets: sql`(${sql.join(
            [
              sql`case ${postContentVariants.id}`,
              ...rows.map(
                (row) =>
                  sql`when ${row.id} then ${JSON.stringify(toStoredFacets(row.body))}::jsonb`,
              ),
              sql`end`,
            ],
            sql` `,
          )})`,
        })
        .where(
          and(
            inArray(
              postContentVariants.id,
              rows.map((row) => row.id),
            ),
            isNull(postContentVariants.bodyFacets),
            // The body still the one read: a body edited meanwhile keeps the facets its own write stored.
            sql`${postContentVariants.body} = (${sql.join(
              [
                sql`case ${postContentVariants.id}`,
                ...rows.map((row) => sql`when ${row.id} then ${row.body}`),
                sql`end`,
              ],
              sql` `,
            )})`,
          ),
        )
        .returning({ id: postContentVariants.id });
      result.filled += filled.length;
    }

    await repairHasLinks([...new Set(rows.map((row) => row.postId))], dryRun, result);
    if (opts.onBatch) await opts.onBatch(cursor, result.scanned);

    batches += 1;
    if (batches % PROGRESS_EVERY_BATCHES === 0) {
      logger.info(`[${SCRIPT_NAME}] progress`, { dryRun, cursor, ...result });
    }
  }

  return result;
}

/** `has_links` for these posts from ALL their renditions, the write path's own derivation; rewritten where it differs. */
async function repairHasLinks(
  postIds: readonly string[],
  dryRun: boolean,
  result: BodyFacetsBackfillResult,
): Promise<void> {
  if (postIds.length === 0) return;
  const db = getDb();
  const [renditions, flags] = await Promise.all([
    db
      .select({ postId: postContentVariants.postId, body: postContentVariants.body })
      .from(postContentVariants)
      .where(inArray(postContentVariants.postId, [...postIds])),
    db
      .select({ id: posts.id, hasLinks: posts.hasLinks })
      .from(posts)
      .where(inArray(posts.id, [...postIds])),
  ]);
  const bodies = new Map<string, { text: string }[]>();
  for (const row of renditions) {
    const list = bodies.get(row.postId) ?? [];
    list.push({ text: row.body });
    bodies.set(row.postId, list);
  }
  const toTrue: string[] = [];
  const toFalse: string[] = [];
  for (const flag of flags) {
    const texts = bodies.get(flag.id) ?? [];
    const wanted = postTextHasLink(texts);
    if (wanted === flag.hasLinks) continue;
    result.hasLinksCandidates += 1;
    if (wanted && !texts.some((entry) => /https?:\/\//i.test(entry.text)))
      result.bareDomainOnly += 1;
    if (!wanted) {
      result.hasLinksToFalse += 1;
      const withoutMentions = texts.map((entry) =>
        stripTextEntities(entry.text, { kinds: MENTION_MARKUP }),
      );
      if (withoutMentions.some((text) => /https?:\/\//i.test(text))) result.toFalseUnexplained += 1;
    }
    (wanted ? toTrue : toFalse).push(flag.id);
  }
  if (dryRun) return;
  for (const [ids, value] of [
    [toTrue, true],
    [toFalse, false],
  ] as const) {
    if (ids.length === 0) continue;
    const written = await db
      .update(posts)
      .set({ hasLinks: value })
      .where(and(inArray(posts.id, ids), eq(posts.hasLinks, !value)))
      .returning({ id: posts.id });
    result.hasLinksWritten += written.length;
  }
}

/** The markup of a hydrated or imported mention, set aside when telling an expected `has_links` loss from a missed link. */
const MENTION_MARKUP = ['mentionDisplay', 'mentionPlaceholder'] as const;

/** Where an applied run has got to (`admin_script_cursors`), so a run stopped by the guard or a crash resumes there. */
const CURSOR_SCOPE = 'renditions';

/**
 * Why a dry run's counts are not sane enough to apply on their own, or none. The one rule `--dry-run-first` applies
 * before writing: a scan that would take `has_links` from more than a handful of posts whose bodies still hold an
 * http(s) URL outside mention markup is missing links, and nothing is written.
 */
export function bodyFacetsDryRunConcern(preview: BodyFacetsBackfillResult): string | null {
  const allowed = Math.max(100, Math.ceil(preview.scanned * 0.001));
  if (preview.toFalseUnexplained > allowed) {
    return `${preview.toFalseUnexplained} posts would lose has_links while holding an http(s) URL (allowed ${allowed})`;
  }
  return null;
}

async function main(): Promise<void> {
  const args = parseScriptArgs([
    'dry-run',
    'dry-run-first',
    'after-id',
    'max-seconds',
    ...BACKFILL_THROTTLE_ARGS,
  ]);
  const dryRun = booleanArg('dry-run', args['dry-run'], true);
  const dryRunFirst = booleanArg('dry-run-first', args['dry-run-first'], false);
  if (dryRunFirst && dryRun) {
    throw new Error('--dry-run-first goes with a write run (--dry-run=false)');
  }
  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun });
  const maxSeconds = Number(args['max-seconds'] ?? '0');
  if (!Number.isFinite(maxSeconds) || maxSeconds < 0) {
    throw new Error('--max-seconds must be a number of seconds');
  }
  const throttle = createBackfillThrottle({ script: SCRIPT_NAME, pauseMs: PAUSE_MS, dryRun });
  await connectPostgres();
  const startedAt = Date.now();
  const deadline = maxSeconds > 0 ? startedAt + maxSeconds * 1000 : undefined;
  logger.info(`[${SCRIPT_NAME}] starting`, { dryRun, dryRunFirst, maxSeconds });

  if (dryRun) {
    const result = await backfillBodyFacets({
      dryRun: true,
      afterId: args['after-id'] || undefined,
      throttle,
      deadline,
    });
    logger.info(`[${SCRIPT_NAME}] dry run complete`, {
      ...result,
      concern: bodyFacetsDryRunConcern(result),
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
    });
    if (result.stopped) process.exitCode = EXIT_BACKFILL_STOPPED;
    return;
  }

  const recorded = await readAdminScriptCursor(SCRIPT_NAME, CURSOR_SCOPE);
  if (recorded?.completedAt && !args['after-id']) {
    logger.info(`[${SCRIPT_NAME}] already complete`, { completedAt: recorded.completedAt });
    return;
  }
  if (dryRunFirst && !recorded) {
    // A whole dry pass, under the same window and guard, before the first write.
    const preview = await backfillBodyFacets({ dryRun: true, throttle, deadline });
    const concern = bodyFacetsDryRunConcern(preview);
    logger.info(`[${SCRIPT_NAME}] dry run complete`, { ...preview, concern });
    if (concern) {
      logger.error(`[${SCRIPT_NAME}] the dry run's counts are not sane; nothing written`, {
        concern,
      });
      process.exitCode = 1;
      return;
    }
    if (preview.stopped) {
      process.exitCode = EXIT_BACKFILL_STOPPED;
      return;
    }
  }
  const previously = recorded?.scanned ?? 0;
  const result = await backfillBodyFacets({
    dryRun: false,
    afterId: args['after-id'] || recorded?.cursor || undefined,
    throttle,
    deadline,
    onBatch: (cursor, scanned) =>
      recordAdminScriptCursor(SCRIPT_NAME, CURSOR_SCOPE, { cursor, scanned: previously + scanned }),
  });
  if (!result.stopped) {
    await recordAdminScriptCursor(SCRIPT_NAME, CURSOR_SCOPE, {
      cursor: result.resumeAfterId,
      scanned: previously + result.scanned,
      completed: true,
    });
  }
  logger.info(`[${SCRIPT_NAME}] complete`, {
    ...result,
    elapsedSec: Math.round((Date.now() - startedAt) / 1000),
  });
  if (result.stopped) process.exitCode = EXIT_BACKFILL_STOPPED;
}

if (require.main === module) {
  main()
    .then(async () => {
      await closeAdminScriptResources();
      process.exit(process.exitCode ?? 0);
    })
    .catch(async (error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources().catch(() => undefined);
      process.exit(backfillExitCode(error));
    });
}
