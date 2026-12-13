/**
 * Mention's own Bluesky accounts, by DID (docs/bluesky-native.md#inbound): the
 * repositories Mention writes on its PDS, one per enrolled user. Jetstream
 * delivers every commit on the network, and this set is what tells the ones
 * about us apart: a reply, quote, mention, like, repost or follow whose subject
 * is one of these DIDs, and our own writes echoing back (authored by one).
 *
 * Held in memory and re-read every minute, like the followed and known sets.
 * Empty until an account is `active`, and while it is empty every inbound path
 * that reads it is a no-op, so the code is inert until accounts exist.
 */

import { findActiveAccountDids } from '../../db/atproto/accountRepository';
import { logger } from '../../utils/logger';
import { didFromAtUri } from './constants';

/** How long the set is reused before it is read again. */
const OWN_ACCOUNTS_TTL_MS = 60_000;

/** `did → oxyUserId` for every active account of ours. */
export interface OwnBlueskyAccounts {
  (): Promise<ReadonlyMap<string, string>>;
  /** Read the set again at the next call (an account was created, activated or removed). */
  refresh(): void;
}

/**
 * The active accounts, re-read every minute or after {@link OwnBlueskyAccounts.refresh}.
 * Callers that arrive while a read is in flight share it. A failed read throws
 * and keeps the previous set for the next caller to retry.
 */
export function createOwnBlueskyAccounts(
  load: () => Promise<ReadonlyArray<{ did: string; oxyUserId: string }>> = findActiveAccountDids,
): OwnBlueskyAccounts {
  let accounts: ReadonlyMap<string, string> = new Map();
  let loadedAt = Number.NEGATIVE_INFINITY;
  let loading: Promise<ReadonlyMap<string, string>> | undefined;

  const read = async (): Promise<ReadonlyMap<string, string>> => {
    if (Date.now() - loadedAt < OWN_ACCOUNTS_TTL_MS) return accounts;
    loading ??= (async () => {
      try {
        const rows = await load();
        accounts = new Map(rows.map((row) => [row.did, row.oxyUserId]));
        loadedAt = Date.now();
        return accounts;
      } finally {
        loading = undefined;
      }
    })();
    return loading;
  };
  return Object.assign(read, {
    refresh() {
      loadedAt = Number.NEGATIVE_INFINITY;
    },
  });
}

/** The process's set, shared by the Jetstream handlers and the post mapper. */
export const ownBlueskyAccounts: OwnBlueskyAccounts = createOwnBlueskyAccounts();

/**
 * The set, or an empty one when it cannot be read: for a path that must not fail
 * on it (the post mapper), where a miss only leaves a link unresolved.
 */
export async function ownBlueskyAccountsOrNone(
  own: OwnBlueskyAccounts = ownBlueskyAccounts,
): Promise<ReadonlyMap<string, string>> {
  try {
    return await own();
  } catch (error) {
    logger.warn('[atproto] own accounts could not be read', { error: String(error) });
    return new Map();
  }
}

/** Whether the AT-URI names a record in one of our repositories. */
export function isOwnRecordUri(uri: string, own: ReadonlyMap<string, string>): boolean {
  if (own.size === 0 || !uri.startsWith('at://')) return false;
  const did = didFromAtUri(uri);
  return did !== undefined && own.has(did);
}
