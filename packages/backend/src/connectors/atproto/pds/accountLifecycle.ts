import { createHash } from 'node:crypto';
import {
  type AtprotoAccountRow,
  claimHandle,
  deleteAccountRecords,
  findAccountByUser,
  recordAccountDid,
  recordAccountError,
  setAccountStatus,
} from '../../../db/atproto/accountRepository';
import { getFediverseSharingStateById } from '../../../services/federation/fediverseSharing';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';
import { logger } from '../../../utils/logger';
import { queueInitialRepository } from '../outbound/outbound';
import { pdsAccountPassword } from './accountPassword';
import { handleForLabel, handleLabelCandidate } from './handles';
import { LinkedBlueskyAccount, oxyRotationKey, registerWithOxy } from './oxyIdentity';
import { PdsError, pdsClient } from './pdsClient';
import { forgetAccessToken } from './sessions';
import { ownBlueskyAccounts } from '../ownAccounts';
import { PROVISIONAL_HANDLE_DOMAIN } from './settings';

/**
 * The life of a Mention account on Bluesky (docs/bluesky-native.md#identity):
 * enrolled (`provisioning`), created on the PDS and moved to its handle
 * (`active`), and deleted when sharing is turned off (`deleted`, the DID kept).
 *
 * Every step is idempotent and resumes from what the row and the PDS already
 * hold, so a failed run is simply run again.
 */

/** How many numbered labels to try before giving up on a username. */
const MAX_HANDLE_ATTEMPTS = 50;

/** Why an account was not enrolled. */
export type EnrollRefusal =
  | 'sharing_off'
  | 'no_username'
  | 'no_handle'
  | 'unavailable'
  | 'linked_bluesky';

/**
 * Enroll the user: claim their handle and leave the account `provisioning`.
 * Only a local account that shares (`fediverseSharing` not off) and has not
 * linked its own Bluesky account is enrolled.
 */
export async function enrollAccount(
  oxyUserId: string,
): Promise<{ enrolled: true; handle: string } | { enrolled: false; reason: EnrollRefusal }> {
  const existing = await findAccountByUser(oxyUserId);
  if (existing && existing.status !== 'deleted') return { enrolled: true, handle: existing.handle };

  const sharing = await getFediverseSharingStateById(oxyUserId);
  if (sharing === 'unavailable') return { enrolled: false, reason: 'unavailable' };
  if (sharing !== 'enabled') return { enrolled: false, reason: 'sharing_off' };

  const user = await getServiceOxyClient().users.get(oxyUserId, { cache: false });
  const username = user?.username?.trim();
  if (!username || username.includes('@')) return { enrolled: false, reason: 'no_username' };

  // Oxy creates the rotation key now, and refuses someone who linked their own
  // Bluesky account: they migrate it instead of getting a duplicate (phase 2).
  try {
    await oxyRotationKey(oxyUserId);
  } catch (error) {
    if (error instanceof LinkedBlueskyAccount) return { enrolled: false, reason: 'linked_bluesky' };
    throw error;
  }

  for (let attempt = 1; attempt <= MAX_HANDLE_ATTEMPTS; attempt++) {
    const label = handleLabelCandidate(username, attempt);
    if (!label) return { enrolled: false, reason: 'no_handle' };
    const handle = handleForLabel(label);
    if (await claimHandle(oxyUserId, username, handle)) return { enrolled: true, handle };
  }
  return { enrolled: false, reason: 'no_handle' };
}

/**
 * The handle an account carries between creation and its real handle. Derived
 * from the Oxy id, so a run that died after `createAccount` finds the same
 * account again instead of creating a second one. 13 characters, within the
 * PDS's 18 for its own domains.
 */
export function provisionalHandle(oxyUserId: string): string {
  const digest = createHash('sha256').update(oxyUserId).digest();
  const base32 = 'abcdefghijklmnopqrstuvwxyz234567';
  const label = Array.from(digest.subarray(0, 12), (byte) => base32[byte % 32]).join('');
  return `p${label}.${PROVISIONAL_HANDLE_DOMAIN}`;
}

/** The address the PDS requires; Mention's PDS sends no mail. */
function accountEmail(oxyUserId: string): string {
  return `${oxyUserId}@accounts.${PROVISIONAL_HANDLE_DOMAIN}`;
}

async function createOnPds(account: AtprotoAccountRow): Promise<string> {
  const provisional = provisionalHandle(account.oxyUserId);
  const existing = await pdsClient.resolveHandle(provisional);
  if (existing) return existing;
  const session = await pdsClient.createAccount({
    handle: provisional,
    email: accountEmail(account.oxyUserId),
    password: pdsAccountPassword(account.oxyUserId),
    inviteCode: await pdsClient.createInviteCode(),
    recoveryKey: await oxyRotationKey(account.oxyUserId),
  });
  return session.did;
}

/**
 * Create the enrolled account on the PDS and move it to its handle:
 *
 * 1. the PDS creates the `did:plc`, with Oxy's rotation key first;
 * 2. the DID is stored, so the handle host answers for the handle;
 * 3. the PDS verifies the handle and updates the DID document;
 * 4. Oxy checks the PLC document and records the DID as this local account;
 * 5. the profile and the history are queued (docs/bluesky-native.md#history),
 *    and the account turns active.
 *
 * A deleted account coming back keeps its DID, which needs Oxy to sign a PLC
 * operation (not built yet): it is refused until then.
 */
export async function provisionAccount(oxyUserId: string): Promise<AtprotoAccountRow> {
  const account = await findAccountByUser(oxyUserId);
  if (!account) throw new Error('The account is not enrolled');
  if (account.status === 'active') return account;
  if (account.status !== 'provisioning') {
    throw new Error(`The account is ${account.status}, not provisioning`);
  }
  try {
    let did = account.did;
    if (!did) {
      did = await createOnPds(account);
      await recordAccountDid(oxyUserId, did);
    } else if (!(await pdsClient.accountExists(did))) {
      // A deleted account coming back on its DID: needs Oxy's PLC signing.
      throw new Error('Re-enabling a deleted account on its DID is not built yet');
    }
    await pdsClient.updateAccountHandle(did, account.handle);
    await registerWithOxy(oxyUserId, did, account.handle);
    // The profile, then the history oldest first, queued before the account
    // turns active: a live write made from then on lands behind them, and a run
    // that dies before the status moves queues them again (every write is
    // idempotent on `atproto_records`).
    const historyPosts = await queueInitialRepository({ oxyUserId, did });
    await setAccountStatus(oxyUserId, 'active');
    // This process sees the new DID at once; the others within a minute.
    ownBlueskyAccounts.refresh();
    logger.info('[BlueskyAccounts] account active', {
      oxyUserId,
      did,
      handle: account.handle,
      historyPosts,
    });
    return { ...account, did, status: 'active', lastError: null };
  } catch (error) {
    await recordAccountError(oxyUserId, describe(error));
    throw error;
  }
}

/**
 * Sharing went off: Bluesky hides the account, then its repository and blobs are
 * deleted. The DID stays in PLC (and Oxy keeps its rotation key) for a later
 * return. An account that never reached the PDS is just marked deleted.
 */
export async function tearDownAccount(oxyUserId: string): Promise<void> {
  const account = await findAccountByUser(oxyUserId);
  if (!account || account.status === 'deleted') return;
  if (account.did) {
    try {
      await pdsClient.setDeactivated(account.did, true);
      await pdsClient.deleteAccount(account.did);
    } catch (error) {
      // Already gone from the PDS: the teardown is done.
      if (!(error instanceof PdsError && error.status === 400)) {
        await recordAccountError(oxyUserId, describe(error));
        throw error;
      }
    }
    await forgetAccessToken(account.did);
  }
  await deleteAccountRecords(oxyUserId);
  await setAccountStatus(oxyUserId, 'deleted');
  ownBlueskyAccounts.refresh();
  logger.info('[BlueskyAccounts] account deleted', { oxyUserId, did: account.did });
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
