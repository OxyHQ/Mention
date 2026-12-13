/**
 * Enroll named Mention accounts on Bluesky and create them on Mention's PDS
 * (docs/bluesky-native.md#enrollment-the-only-switch). Until the bulk launch
 * this is the only way an account is created: the test user first.
 *
 *   bun src/scripts/enrollBlueskyAccounts.ts --usernames=test
 *   bun src/scripts/enrollBlueskyAccounts.ts --usernames=test --dry-run=false \
 *     --confirm=enrollBlueskyAccounts
 *
 * A dry run (the default) reports what each account would get and changes
 * nothing. A real run enrolls each account (only one whose sharing is on),
 * creates it on the PDS and moves it to its handle. Each step is idempotent, so
 * a failed account is retried by running the script again.
 */

import { getServiceOxyClient } from '../utils/oxyHelpers';
import { logger } from '../utils/logger';
import { connectPostgres } from '../db/postgres';
import { findAccountByUser } from '../db/atproto/accountRepository';
import { enrollAccount, provisionAccount } from '../connectors/atproto/pds/accountLifecycle';
import { handleForLabel, handleLabelCandidate } from '../connectors/atproto/pds/handles';
import { getFediverseSharingStateById } from '../services/federation/fediverseSharing';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';

const SCRIPT_NAME = 'enrollBlueskyAccounts';

/** What happened to one account. */
interface Outcome {
  username: string;
  result: string;
  handle?: string;
  did?: string | null;
}

async function enrollOne(username: string, dryRun: boolean): Promise<Outcome> {
  const user = await getServiceOxyClient().users.byUsername(username, { cache: false });
  const oxyUserId = String(user?._id ?? user?.id ?? '');
  if (!oxyUserId) return { username, result: 'unknown_user' };

  if (dryRun) {
    const existing = await findAccountByUser(oxyUserId);
    if (existing) {
      return {
        username,
        result: `exists:${existing.status}`,
        handle: existing.handle,
        did: existing.did,
      };
    }
    const sharing = await getFediverseSharingStateById(oxyUserId);
    const label = handleLabelCandidate(username, 1);
    return {
      username,
      result: sharing === 'enabled' ? 'would_enroll' : `would_skip:${sharing}`,
      handle: label ? handleForLabel(label) : undefined,
    };
  }

  const enrolled = await enrollAccount(oxyUserId);
  if (!enrolled.enrolled) return { username, result: `skipped:${enrolled.reason}` };
  const account = await provisionAccount(oxyUserId);
  return { username, result: account.status, handle: account.handle, did: account.did };
}

async function main(): Promise<number> {
  const args = parseScriptArgs(['usernames', 'dry-run', 'confirm']);
  const dryRun = booleanArg('dry-run', args['dry-run'], true);
  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun });
  const usernames = (args.usernames ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  if (usernames.length === 0) throw new Error('--usernames=<a,b,…> is required');

  await connectPostgres();
  let failed = 0;
  for (const username of usernames) {
    try {
      logger.info(`[${SCRIPT_NAME}] account`, { dryRun, ...(await enrollOne(username, dryRun)) });
    } catch (error) {
      failed += 1;
      logger.error(`[${SCRIPT_NAME}] account failed`, {
        username,
        reason: error instanceof Error ? error.message : 'unknown',
      });
    }
  }
  return failed > 0 ? 1 : 0;
}

if (require.main === module) {
  main()
    .then(async (code) => {
      await closeAdminScriptResources();
      process.exit(code);
    })
    .catch(async (error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources().catch(() => undefined);
      process.exit(1);
    });
}
