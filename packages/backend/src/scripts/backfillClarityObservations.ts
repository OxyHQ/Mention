/**
 * One-shot: push the federated link cards stored before the dual write (`post_link_previews` rows with no
 * `clarity_observation_id`) to Clarity as observations of their post, and record each reference.
 *
 * WHY. Link information moves to Clarity, which every Oxy app reads it from; Mention keeps only the reference. New
 * cards are pushed when they are stored (`storeRemoteLinkPreviews`); this does the same for the older ones, so reads
 * can move to Clarity with every card there. It uses the same push (`syncClarityObservations` is per post; this is
 * per card, with the same request), so the two cannot disagree on what a card is.
 *
 * ONE RUN, ACROSS NIGHTS. Batches run only inside the shared guard's off-peak UTC window and sleep outside it, so one
 * run started at any hour works through the cards over as many nights as it takes. An applied run records where it
 * got to after every batch (`admin_script_cursors`, scope `cards`) and resumes there when started again; one that
 * finished with every card taken says so and does nothing. `--dry-run-first` (with a write run) counts first, under
 * the same window. An observation never enqueues a Clarity crawl: it is a row read by id.

 * SAFETY:
 *  1. `--dry-run` defaults to true: it counts the cards it would push, by network, and writes nothing anywhere.
 *  2. A write run needs `--confirm=backfillClarityObservations` (`assertAdminMutationAllowed`).
 *  3. A reference is recorded only on the card that was pushed (same post, position and URL); a card replaced
 *     meanwhile keeps NULL and its new self was pushed by its own write.
 *  4. Idempotent: Clarity answers the same id for the same post and URL, and a filled card leaves the candidate set.
 *
 * Runnable as an ECS one-shot (`run-clarity-observations-backfill.yml`, which launches it and returns; its `report`
 * mode reads the task's progress):
 *   bun packages/backend/dist/src/scripts/backfillClarityObservations.js
 *   bun packages/backend/dist/src/scripts/backfillClarityObservations.js --dry-run=false --dry-run-first=true \
 *     --confirm=backfillClarityObservations
 */

import { and, asc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { linkPreviewSubject } from '../connectors/shared/linkPreviews';
import { setPostLinkPreviewObservation } from '../db/posts/postLinkPreviewRepository';
import { connectPostgres, getDb } from '../db/postgres';
import { postLinkPreviews } from '../db/schema/postContent';
import { posts } from '../db/schema/posts';
import { getClarityClient } from '../utils/clarityClient';
import { logger } from '../utils/logger';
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

const SCRIPT_NAME = 'backfillClarityObservations';

/** Cards per batch. */
const BATCH_SIZE = 100;

/** Rest between batches of a CLI run. */
const PAUSE_MS = 200;

export interface ClarityObservationsBackfillResult {
  /** Cards with no reference the run reached. */
  scanned: number;
  /** Of those, the ActivityPub and the Bluesky ones. */
  activitypub: number;
  atproto: number;
  /** References recorded (always 0 on a dry run). */
  recorded: number;
  /** Cards Clarity refused or could not answer for; they stay candidates. */
  failed: number;
  stopped: boolean;
  /** The last card id the run finished: where a re-run resumes. */
  resumeAfterId: string;
}

/** The observation client the backfill needs: what `ClarityClient` provides. */
export interface ObservationClient {
  observeDocument(request: {
    url: string;
    title?: string;
    description?: string;
    source: 'activitypub' | 'atproto';
    subject: string;
  }): Promise<{ id: string }>;
}

/** The network a stored card came from: a Bluesky post's id is an `at://` URI. */
export function cardSource(activityId: string | null): 'activitypub' | 'atproto' {
  return activityId?.startsWith('at://') ? 'atproto' : 'activitypub';
}

export async function backfillClarityObservations(
  opts: {
    dryRun?: boolean;
    afterId?: string;
    deadline?: number;
    throttle?: BackfillThrottle;
    client?: ObservationClient;
    /** Only these posts' cards (the suites); every post when absent. */
    postIds?: readonly string[];
    /** Called after each batch with the last id finished and the cards reached so far (the resume cursor). */
    onBatch?: (cursor: string, scanned: number) => Promise<unknown>;
  } = {},
): Promise<ClarityObservationsBackfillResult> {
  const dryRun = opts.dryRun ?? true;
  const throttle = opts.throttle ?? fixedPauseThrottle(0);
  const db = getDb();
  const result: ClarityObservationsBackfillResult = {
    scanned: 0,
    activitypub: 0,
    atproto: 0,
    recorded: 0,
    failed: 0,
    stopped: false,
    resumeAfterId: opts.afterId ?? '',
  };
  let cursor = opts.afterId ?? '';
  const client = dryRun ? undefined : (opts.client ?? (await getClarityClient()));

  for (;;) {
    if (opts.deadline !== undefined && Date.now() >= opts.deadline) {
      result.stopped = true;
      break;
    }
    await throttle.beforeBatch({ scope: 'cards', cursor, scanned: result.scanned });
    const rows = await db
      .select({
        id: postLinkPreviews.id,
        postId: postLinkPreviews.postId,
        position: postLinkPreviews.position,
        url: postLinkPreviews.url,
        title: postLinkPreviews.title,
        description: postLinkPreviews.description,
        activityId: posts.federationActivityId,
      })
      .from(postLinkPreviews)
      .innerJoin(posts, eq(posts.id, postLinkPreviews.postId))
      .where(
        and(
          isNull(postLinkPreviews.clarityObservationId),
          gt(postLinkPreviews.id, cursor),
          opts.postIds ? inArray(postLinkPreviews.postId, [...opts.postIds]) : undefined,
        ),
      )
      .orderBy(asc(postLinkPreviews.id))
      .limit(BATCH_SIZE);
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;
    result.resumeAfterId = cursor;
    result.scanned += rows.length;

    for (const row of rows) {
      const source = cardSource(row.activityId);
      result[source] += 1;
      if (!client) continue;
      try {
        const { id } = await throttle.outsideBatch(() =>
          client.observeDocument({
            url: row.url,
            ...(row.title ? { title: row.title } : {}),
            ...(row.description ? { description: row.description } : {}),
            source,
            subject: linkPreviewSubject(row.postId),
          }),
        );
        if (await setPostLinkPreviewObservation(row.postId, row.position, row.url, id))
          result.recorded += 1;
      } catch (error) {
        result.failed += 1;
        logger.warn(`[${SCRIPT_NAME}] Clarity did not take a card`, {
          cardId: row.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (opts.onBatch) await opts.onBatch(cursor, result.scanned);
  }
  return result;
}

/** Where an applied run has got to (`admin_script_cursors`), so a stopped or dead run resumes there. */
const CURSOR_SCOPE = 'cards';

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
    const result = await backfillClarityObservations({
      dryRun: true,
      afterId: args['after-id'] || undefined,
      throttle,
      deadline,
    });
    logger.info(`[${SCRIPT_NAME}] dry run complete`, {
      ...result,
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
    // The counts, by network, before the first push; an observation is a row read by id, so any count is sane.
    const preview = await backfillClarityObservations({ dryRun: true, throttle, deadline });
    logger.info(`[${SCRIPT_NAME}] dry run complete`, preview);
    if (preview.stopped) {
      process.exitCode = EXIT_BACKFILL_STOPPED;
      return;
    }
  }
  const previously = recorded?.scanned ?? 0;
  const result = await backfillClarityObservations({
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
      completed: result.failed === 0,
    });
  }
  logger.info(`[${SCRIPT_NAME}] complete`, {
    ...result,
    elapsedSec: Math.round((Date.now() - startedAt) / 1000),
  });
  if (result.stopped || result.failed > 0) process.exitCode = EXIT_BACKFILL_STOPPED;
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
