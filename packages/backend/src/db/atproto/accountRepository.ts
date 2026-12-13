/**
 * `atproto_accounts`: Mention's own Bluesky accounts. See the table's docblock in
 * `schema/atproto.ts` and docs/bluesky-native.md.
 */

import { and, eq, ne, sql } from 'drizzle-orm';
import { getDb } from '../postgres';
import { type ATPROTO_ACCOUNT_STATUSES, atprotoAccounts, atprotoRecords } from '../schema/atproto';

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

/** An account row, whole. */
export type AtprotoAccountRow = typeof atprotoAccounts.$inferSelect;

/** The user's account row, or null when they were never enrolled. */
export async function findAccountByUser(oxyUserId: string): Promise<AtprotoAccountRow | null> {
  const [row] = await getDb()
    .select()
    .from(atprotoAccounts)
    .where(eq(atprotoAccounts.oxyUserId, oxyUserId))
    .limit(1);
  return row ?? null;
}

/** Postgres' unique-violation code. */
const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: unknown; cause?: { code?: unknown } } | null)?.code;
  const causeCode = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return code === UNIQUE_VIOLATION || causeCode === UNIQUE_VIOLATION;
}

/**
 * Enroll the user under `handle`: a new `provisioning` row, or a deleted one
 * brought back (keeping its DID). False when another live account holds the
 * handle, so the caller tries the next candidate.
 */
export async function claimHandle(
  oxyUserId: string,
  username: string,
  handle: string,
): Promise<boolean> {
  try {
    await getDb()
      .insert(atprotoAccounts)
      .values({ oxyUserId, username, handle, status: 'provisioning' })
      .onConflictDoUpdate({
        target: atprotoAccounts.oxyUserId,
        set: { username, handle, status: 'provisioning', lastError: null, updatedAt: sql`now()` },
        setWhere: eq(atprotoAccounts.status, 'deleted'),
      });
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) return false;
    throw error;
  }
}

/** Record the DID the PDS created for the account. */
export async function recordAccountDid(oxyUserId: string, did: string): Promise<void> {
  await getDb()
    .update(atprotoAccounts)
    .set({ did, updatedAt: sql`now()` })
    .where(eq(atprotoAccounts.oxyUserId, oxyUserId));
}

/** Move the account to `status`, keeping the last failure (null clears it). */
export async function setAccountStatus(
  oxyUserId: string,
  status: AtprotoAccountStatus,
  lastError: string | null = null,
): Promise<void> {
  await getDb()
    .update(atprotoAccounts)
    .set({ status, lastError, updatedAt: sql`now()` })
    .where(eq(atprotoAccounts.oxyUserId, oxyUserId));
}

/** Note a failed lifecycle step without changing the status. */
export async function recordAccountError(oxyUserId: string, lastError: string): Promise<void> {
  await getDb()
    .update(atprotoAccounts)
    .set({ lastError: lastError.slice(0, 500), updatedAt: sql`now()` })
    .where(eq(atprotoAccounts.oxyUserId, oxyUserId));
}

/** Forget every record written into the account's repository (it was deleted). */
export async function deleteAccountRecords(oxyUserId: string): Promise<void> {
  await getDb().delete(atprotoRecords).where(eq(atprotoRecords.oxyUserId, oxyUserId));
}
