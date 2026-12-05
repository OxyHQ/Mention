/**
 * Erase one Oxy account's Mention data by hand (OxyHQ/Mention#1169).
 *
 * For accounts deleted in Oxy BEFORE the account-event webhook existed, which
 * therefore never produced an event Mention could receive (the issue's
 * `01a0d834-b80a-7cbd-b416-5502d33318c9` is one). Anything deleted after it
 * shipped arrives on its own; this is not the normal path.
 *
 * It goes through exactly the same code as an Oxy event: a row in
 * `account_erasures` (event id `operator:<oxy user id>`, so a re-run resumes the
 * same row instead of starting another), then `processAccountErasure`.
 *
 * RESUMING A STUCK ERASURE. It is also how an erasure that reached the retry
 * ceiling (`services/accounts/accountErasure/erasureRetry.ts`, the
 * `account_erasure_stuck` alarm) is resumed once its cause is fixed. When the
 * account already has unfinished rows in `account_erasures` (an Oxy event the
 * queue gave up on, or an earlier operator run), a live run resumes THOSE, now,
 * past their backoff and their ceiling, instead of recording a new one. Same
 * inputs: the account id, and the handle if the row lacks it.
 *
 * SAFETY
 *  - Dry run by default: prints what WOULD be erased, per category, and writes
 *    nothing. Always run it first.
 *  - A live run needs `--confirm=eraseOxyAccount`.
 *  - It REFUSES an account Oxy still resolves as active. A deletion is never
 *    inferred, but an operator erasing a live person's data by typo is the one
 *    mistake this script can make, so it asks Oxy first. A 404 (deleted) or an
 *    `archived` account (deleted, financial records retained) proceeds; anything
 *    else, including Oxy being unreachable, stops.
 *
 * ENVIRONMENT
 *   --oxy-user-id   required  the Oxy account id
 *   --username      optional  the handle at deletion time, so the fediverse
 *                                 can be sent Deletes (Oxy no longer knows it)
 *   --dry-run       default true
 *
 * Run in production through `.github/workflows/run-account-erasure.yml` (an ECS
 * one-shot inside the VPC), never from a workstation.
 */

import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { connectPostgres } from '../db/postgres';
import {
  findUnfinishedAccountErasures,
  recordAccountErasureRequest,
  setAccountErasureUsername,
} from '../db/accountErasures/accountErasureRepository';
import {
  previewAccountErasure,
  processAccountErasure,
} from '../services/accounts/accountErasure/AccountErasureService';
import { normalizeUsername } from '../services/accounts/accountErasure/oxyAccountEvents';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { logger } from '../utils/logger';

export const SCRIPT_NAME = 'eraseOxyAccount';

/** What Oxy says about the account. Only `deleted` and `archived` may be erased. */
export type OxyAccountState = 'deleted' | 'archived' | 'active' | 'unknown';

function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const status = Reflect.get(error, 'status') ?? Reflect.get(error, 'statusCode');
  return typeof status === 'number' ? status : undefined;
}

export async function readOxyAccountState(oxyUserId: string): Promise<OxyAccountState> {
  try {
    const user: unknown = await getServiceOxyClient().users.get(oxyUserId);
    if (!user) return 'deleted';
    const accountStatus = typeof user === 'object' ? Reflect.get(user, 'accountStatus') : undefined;
    return accountStatus === 'archived' ? 'archived' : 'active';
  } catch (error) {
    return statusOf(error) === 404 ? 'deleted' : 'unknown';
  }
}

export interface EraseOptions {
  oxyUserId: string;
  username: string | null;
  dryRun: boolean;
}

export async function runOperatorErasure(options: EraseOptions): Promise<Record<string, unknown>> {
  const state = await readOxyAccountState(options.oxyUserId);
  if (state === 'active' || state === 'unknown') {
    throw new Error(
      `[${SCRIPT_NAME}] refused: Oxy reports the account as ${state}. Only an account Oxy has ` +
        'deleted (404) or archived may be erased by hand.',
    );
  }

  if (options.dryRun) {
    const preview = await previewAccountErasure(options.oxyUserId);
    return { dryRun: true, oxyState: state, federated: options.username !== null, preview };
  }

  const eventIds = await eventsToRun(options, state);
  const runs: Array<Record<string, unknown>> = [];
  for (const eventId of eventIds) {
    if (options.username) await setAccountErasureUsername(eventId, options.username);
    runs.push({ eventId, ...(await processAccountErasure(eventId, { operator: true })) });
  }
  return { dryRun: false, oxyState: state, ...runs[0], ...(runs.length > 1 ? { runs } : {}) };
}

/**
 * The ledger rows a live run runs: every unfinished erasure of the account (to
 * resume one the automatic retries gave up on), else the operator's own row,
 * recorded now (a re-run finds the same one).
 */
async function eventsToRun(options: EraseOptions, state: OxyAccountState): Promise<string[]> {
  const unfinished = await findUnfinishedAccountErasures(options.oxyUserId);
  if (unfinished.length > 0) return unfinished.map((row) => row.eventId);

  const eventId = `operator:${options.oxyUserId}`;
  await recordAccountErasureRequest({
    eventId,
    oxyUserId: options.oxyUserId,
    source: 'operator',
    reason: 'account.deleted',
    occurredAt: null,
    retained: state === 'archived',
    username: options.username,
  });
  return [eventId];
}

async function main(): Promise<void> {
  const args = parseScriptArgs(['dry-run', 'oxy-user-id', 'username']);
  const oxyUserId = args['oxy-user-id']?.trim() ?? '';
  if (!oxyUserId) throw new Error(`[${SCRIPT_NAME}] --oxy-user-id is required`);
  const dryRun = booleanArg('dry-run', args['dry-run'], true);
  const rawUsername = args.username;
  const username = normalizeUsername(rawUsername);
  if (rawUsername && rawUsername.trim() && !username) {
    throw new Error(`[${SCRIPT_NAME}] --username is not a plain handle`);
  }

  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun });
  await connectPostgres();
  const result = await runOperatorErasure({ oxyUserId, username, dryRun });
  // Counts only; nothing here is content.
  logger.info(`[${SCRIPT_NAME}] ${dryRun ? 'dry run' : 'erasure'} finished`, result);
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  main()
    .then(async () => {
      await closeAdminScriptResources();
      process.exit(0);
    })
    .catch(async (error: unknown) => {
      logger.error(`[${SCRIPT_NAME}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources();
      process.exit(1);
    });
}
