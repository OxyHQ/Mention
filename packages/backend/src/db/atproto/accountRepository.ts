/**
 * `atproto_accounts`: Mention's own Bluesky accounts. See the table's docblock in
 * `schema/atproto.ts` and docs/bluesky-native.md.
 */

import { and, eq, ne } from 'drizzle-orm';
import { getDb } from '../postgres';
import { type ATPROTO_ACCOUNT_STATUSES, atprotoAccounts } from '../schema/atproto';

export type AtprotoAccountStatus = (typeof ATPROTO_ACCOUNT_STATUSES)[number];

/** What the handle host needs to answer for a handle. */
export interface HandleHostAccount {
  did: string | null;
  username: string;
  status: AtprotoAccountStatus;
}

/**
 * The account that holds `handle` now (any status but `deleted`), or null when
 * nobody does. One index probe (`atproto_accounts_live_handle_key`).
 */
export async function findAccountByHandle(handle: string): Promise<HandleHostAccount | null> {
  const [row] = await getDb()
    .select({
      did: atprotoAccounts.did,
      username: atprotoAccounts.username,
      status: atprotoAccounts.status,
    })
    .from(atprotoAccounts)
    .where(and(eq(atprotoAccounts.handle, handle), ne(atprotoAccounts.status, 'deleted')))
    .limit(1);
  return row ?? null;
}
