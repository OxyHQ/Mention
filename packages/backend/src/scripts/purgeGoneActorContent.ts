/**
 * Delete what Mention still holds of ActivityPub accounts that were deleted at
 * their origin. The rules — what is asked of the origin, and what is kept — are
 * `connectors/activitypub/goneActorContentPurge.ts`.
 *
 * IRREVERSIBLE. Run the dry run first, then one actor, then a small
 * `PURGE_POST_LIMIT`.
 *
 * ## Running it (Fargate one-shot)
 *
 *   bun packages/backend/dist/src/scripts/purgeGoneActorContent.js
 *   DRY_RUN=false CONFIRM_ADMIN_MUTATION=purgeGoneActorContent \
 *     bun packages/backend/dist/src/scripts/purgeGoneActorContent.js
 *
 *   DRY_RUN                    `false` deletes; anything else only reports (default).
 *                              A dry run asks the origins and reads; it writes nothing.
 *                              It starts after the stored cursor, as the next live run
 *                              would, and is not bounded by PURGE_POST_LIMIT.
 *   PURGE_ACTOR_URI            only this actor (a canary); the stored cursor is not used.
 *                              Set but empty or not a URL, the run is refused
 *   PURGE_ACTOR_LIMIT          actors examined this run (default 100)
 *   PURGE_POST_LIMIT           posts a live run may delete (default 5000)
 *   PURGE_BATCH_SIZE           posts per batch (default 25)
 *   PURGE_MIN_TOMBSTONE_DAYS   days the actor row must have been untouched (default 7, minimum 1)
 *   RESET_CURSOR               `true` forgets the stored cursor first
 *   BACKFILL_WINDOW_UTC        the off-peak window and the rest of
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
import { backfillExitCode, createBackfillThrottle } from './lib/backfillThrottle';

/** Rest between batches of a CLI run, so the request path keeps its I/O. */
const CLI_PAUSE_MS = 500;

type Environment = Readonly<Record<string, string | undefined>>;

function positiveInt(env: Environment, name: string): number | undefined {
  const raw = env[name]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer (got "${raw}")`);
  }
  return value;
}

/**
 * The run the environment asks for. Anything but `DRY_RUN=false` is a dry run,
 * and a live one is refused without `CONFIRM_ADMIN_MUTATION` naming this script.
 */
export function purgeOptionsFromEnv(env: Environment): GoneActorPurgeOptions {
  const dryRun = (env.DRY_RUN ?? 'true').trim().toLowerCase() !== 'false';
  assertAdminMutationAllowed({ scriptName: GONE_ACTOR_PURGE_SCRIPT, dryRun, environment: env });
  const actorUri = env.PURGE_ACTOR_URI?.trim();
  // Set but unusable must never widen the run to every actor.
  if (env.PURGE_ACTOR_URI !== undefined && !(actorUri && URL.canParse(actorUri))) {
    throw new Error('PURGE_ACTOR_URI is set but is not an actor URL; unset it to walk every actor');
  }
  return {
    dryRun,
    ...(actorUri ? { actorUris: [actorUri], ignoreCursor: true } : {}),
    actorLimit: positiveInt(env, 'PURGE_ACTOR_LIMIT'),
    postLimit: positiveInt(env, 'PURGE_POST_LIMIT'),
    batchSize: positiveInt(env, 'PURGE_BATCH_SIZE'),
    minTombstoneAgeDays: positiveInt(env, 'PURGE_MIN_TOMBSTONE_DAYS'),
    resetCursor: env.RESET_CURSOR?.trim().toLowerCase() === 'true',
  };
}

async function main(): Promise<void> {
  const options = purgeOptionsFromEnv(process.env);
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
