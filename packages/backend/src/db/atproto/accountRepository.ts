/**
 * `atproto_accounts`: Mention's own Bluesky accounts. See the table's docblock in
 * `schema/atproto.ts` and docs/bluesky-native.md.
 */

import { and, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { getDb } from '../postgres';
import { type ATPROTO_ACCOUNT_STATUSES, atprotoAccounts, atprotoRecords } from '../schema/atproto';
import { posts } from '../schema/posts';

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

/** The active accounts of these users, keyed by Oxy user id (one index probe each). */
export async function findActiveAccountsByUsers(
  oxyUserIds: readonly string[],
): Promise<Map<string, { did: string; handle: string }>> {
  const accounts = new Map<string, { did: string; handle: string }>();
  if (oxyUserIds.length === 0) return accounts;
  const rows = await getDb()
    .select({
      oxyUserId: atprotoAccounts.oxyUserId,
      did: atprotoAccounts.did,
      handle: atprotoAccounts.handle,
    })
    .from(atprotoAccounts)
    .where(
      and(
        inArray(atprotoAccounts.oxyUserId, [...oxyUserIds]),
        eq(atprotoAccounts.status, 'active'),
      ),
    );
  for (const row of rows) {
    if (row.did) accounts.set(row.oxyUserId, { did: row.did, handle: row.handle });
  }
  return accounts;
}

/** Whether `did` is one of Mention's own accounts (any status: the DID outlives a deletion). */
export async function isOwnAccountDid(did: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ oxyUserId: atprotoAccounts.oxyUserId })
    .from(atprotoAccounts)
    .where(eq(atprotoAccounts.did, did))
    .limit(1);
  return row !== undefined;
}

/** A record Mention wrote, as `atproto_records` holds it. */
export type AtprotoRecordRow = typeof atprotoRecords.$inferSelect;

/** The record standing for `subject` in the account's `collection`, or null. */
export async function findRecord(
  oxyUserId: string,
  collection: string,
  subject: string,
): Promise<AtprotoRecordRow | null> {
  const [row] = await getDb()
    .select()
    .from(atprotoRecords)
    .where(
      and(
        eq(atprotoRecords.oxyUserId, oxyUserId),
        eq(atprotoRecords.collection, collection),
        eq(atprotoRecords.subject, subject),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The post record any of Mention's accounts wrote for local post `postId`, or
 * null. A post has one author, so at most one account holds it.
 */
export async function findPostRecordRef(
  postId: string,
  collection: string,
): Promise<{ uri: string; cid: string } | null> {
  const [row] = await getDb()
    .select({ uri: atprotoRecords.uri, cid: atprotoRecords.cid })
    .from(atprotoRecords)
    .where(and(eq(atprotoRecords.collection, collection), eq(atprotoRecords.subject, postId)))
    .limit(1);
  return row ?? null;
}

/** Record (or move) the mapping of `subject` to the record just written. */
export async function saveRecord(row: {
  oxyUserId: string;
  collection: string;
  subject: string;
  rkey: string;
  uri: string;
  cid: string;
}): Promise<void> {
  await getDb()
    .insert(atprotoRecords)
    .values(row)
    .onConflictDoUpdate({
      target: [atprotoRecords.oxyUserId, atprotoRecords.collection, atprotoRecords.subject],
      set: { rkey: row.rkey, uri: row.uri, cid: row.cid, updatedAt: sql`now()` },
    });
}

/** Forget the mapping of `subject` (its record was deleted). */
export async function deleteRecordMapping(
  oxyUserId: string,
  collection: string,
  subject: string,
): Promise<void> {
  await getDb()
    .delete(atprotoRecords)
    .where(
      and(
        eq(atprotoRecords.oxyUserId, oxyUserId),
        eq(atprotoRecords.collection, collection),
        eq(atprotoRecords.subject, subject),
      ),
    );
}

/** An active account's DID and the user it belongs to. */
export interface ActiveAccountDid {
  did: string;
  oxyUserId: string;
}

/**
 * Every `active` account's DID: the set Jetstream's inbound filter matches
 * against. Empty until a user is enrolled, which keeps the inbound paths inert.
 */
export async function findActiveAccountDids(): Promise<ActiveAccountDid[]> {
  const rows = await getDb()
    .select({ did: atprotoAccounts.did, oxyUserId: atprotoAccounts.oxyUserId })
    .from(atprotoAccounts)
    .where(and(eq(atprotoAccounts.status, 'active'), isNotNull(atprotoAccounts.did)));
  return rows.flatMap((row) => (row.did ? [{ did: row.did, oxyUserId: row.oxyUserId }] : []));
}

/** The local post one of our records stands for. */
export interface OwnRecordPost {
  id: string;
  threadId: string | null;
}

/**
 * `record AT-URI → local post` for the records among `uris` that Mention wrote
 * into its own repositories under `collection` (the post records, for a reply,
 * a quote, a like or a repost that names one). A URI that is not ours, or whose
 * post is gone, is absent. One probe of `atproto_records_uri_key`.
 */
export async function findOwnRecordPosts(
  uris: readonly string[],
  collection: string,
): Promise<Map<string, OwnRecordPost>> {
  const found = new Map<string, OwnRecordPost>();
  const unique = [...new Set(uris.filter((uri) => uri.length > 0))];
  if (unique.length === 0) return found;
  const rows = await getDb()
    .select({ uri: atprotoRecords.uri, id: posts.id, threadId: posts.threadId })
    .from(atprotoRecords)
    .innerJoin(posts, eq(posts.id, atprotoRecords.subject))
    .where(and(inArray(atprotoRecords.uri, unique), eq(atprotoRecords.collection, collection)));
  for (const row of rows) found.set(row.uri, { id: row.id, threadId: row.threadId });
  return found;
}
