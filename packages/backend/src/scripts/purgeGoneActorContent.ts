/**
 * Delete what Mention still holds of ActivityPub accounts that were deleted at
 * their origin. The rules — what is asked of the origin, and what is kept — are
 * `connectors/activitypub/goneActorContentPurge.ts`.
 *
 * IRREVERSIBLE. Run the dry run first, then one actor, then a small
 * `--post-limit`.
 *
 * ## Running it (Fargate one-shot)
 *
 *   bun packages/backend/dist/src/scripts/purgeGoneActorContent.js
 *   bun packages/backend/dist/src/scripts/purgeGoneActorContent.js --dry-run=false \
 *     --confirm=purgeGoneActorContent
 *
 *   --dry-run                    `false` deletes; anything else only reports (default).
 *                              A dry run asks the origins and reads; it writes nothing.
 *                              It starts after the stored cursor, as the next live run
 *                              would, and is not bounded by --post-limit.
 *   --actor-uri            only this actor (a canary); the stored cursor is not used.
 *                              Set but empty or not a URL, the run is refused
 *   --actor-limit          actors examined this run (default 100)
 *   --post-limit           posts a live run may delete (default 5000)
 *   --batch-size           posts per batch (default 25)
 *   --min-tombstone-days   days the actor row must have been untouched (default 7, minimum 1)
 *   --reset-cursor               `true` forgets the stored cursor first
 *   --throttle-window        the off-peak window and the rest of
 *                              `lib/backfillThrottle`, which exits 75 when the
 *                              database stays slow
 *
 * A live run stores the last actor it finished and resumes after it; a run after
 * a finished pass starts a new one, which asks the unconfirmed origins again.
 */

import { connectPostgres } from '../db/postgres';
import {
  GONE_ACTOR_PURGE_SCRIPT,
  type GoneActorPurgeOptions,
  purgeGoneActorContent,
} from '../connectors/activitypub/goneActorContentPurge';
import { logger } from '../utils/logger';
import { assertAdminRunComplete, closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';
import {
  BACKFILL_THROTTLE_ARGS,
  backfillExitCode,
  createBackfillThrottle,
} from './lib/backfillThrottle';

/** Rest between batches of a CLI run, so the request path keeps its I/O. */
const CLI_PAUSE_MS = 500;

type Environment = Readonly<Record<string, string | undefined>>;

function positiveInt(name: string, value: string | undefined): number | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`--${name} must be a positive integer, got "${raw}"`);
  }
  return parsed;
}

/**
 * The run the command line asks for. It is a dry run unless `--dry-run=false`,
 * and a live one is refused without `--confirm` naming this script.
 */
export function purgeOptionsFromArgs(
  argv: readonly string[] = process.argv.slice(2),
  env: Environment = process.env,
): GoneActorPurgeOptions {
  const args = parseScriptArgs(
    [
      'dry-run',
      'actor-uri',
      'actor-limit',
      'post-limit',
      'batch-size',
      'min-tombstone-days',
      'reset-cursor',
      ...BACKFILL_THROTTLE_ARGS,
    ],
    argv,
    env,
  );
  const dryRun = booleanArg('dry-run', args['dry-run'], true);
  assertAdminMutationAllowed({
    scriptName: GONE_ACTOR_PURGE_SCRIPT,
    dryRun,
    argv,
    environment: env,
  });
  const rawActorUri = args['actor-uri'];
  const actorUri = rawActorUri?.trim();
  // Given but unusable must never widen the run to every actor.
  if (rawActorUri !== undefined && !(actorUri && URL.canParse(actorUri))) {
    throw new Error('--actor-uri is not an actor URL; omit it to walk every actor');
  }
  return {
    dryRun,
    ...(actorUri ? { actorUris: [actorUri], ignoreCursor: true } : {}),
    actorLimit: positiveInt('actor-limit', args['actor-limit']),
    postLimit: positiveInt('post-limit', args['post-limit']),
    batchSize: positiveInt('batch-size', args['batch-size']),
    minTombstoneAgeDays: positiveInt('min-tombstone-days', args['min-tombstone-days']),
    resetCursor: booleanArg('reset-cursor', args['reset-cursor'], false),
  };
}

async function main(): Promise<void> {
  const options = purgeOptionsFromArgs();
  const throttle = createBackfillThrottle({
    script: GONE_ACTOR_PURGE_SCRIPT,
    pauseMs: CLI_PAUSE_MS,
    dryRun: options.dryRun,
  });

  await connectPostgres();
  logger.info(`[${GONE_ACTOR_PURGE_SCRIPT}] starting`, { dryRun: options.dryRun });
  const { cursor: _cursor, ...report } = await purgeGoneActorContent({ ...options, throttle });
  logger.info(`[${GONE_ACTOR_PURGE_SCRIPT}] done`, report);
  assertAdminRunComplete(GONE_ACTOR_PURGE_SCRIPT, {
    cursorWriteFailed: report.cursorWriteFailed,
  });
}

if (require.main === module) {
  main()
    .then(async () => {
      await closeAdminScriptResources();
      process.exit(0);
    })
    .catch(async (error) => {
      logger.error(`[${GONE_ACTOR_PURGE_SCRIPT}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources().catch(() => undefined);
      process.exit(backfillExitCode(error));
    });
}
