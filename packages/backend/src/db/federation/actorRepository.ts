/**
 * The ONLY module that knows a federated actor is two tables and a dozen flat
 * `outbox_backfill_*` columns.
 *
 * Everything above it — the `@oxy.so/federation` actor resolver's store adapter,
 * the delivery service, the follow/inbox/outbox services, the profile-sync job,
 * hydration, the feed controllers and the maintenance scripts — reads and writes
 * a whole {@link FederatedActorRecord}.
 *
 * ## Three traps this module is written against
 *
 * 1. **`<>` against a possibly-NULL value.** "the backfilled outbox URL differs
 *    from the current one" must select every actor that has never been
 *    backfilled. SQL's `<>` yields NULL — not true — the moment either side is
 *    NULL, so a plain `<>` drops exactly the rows the predicate exists to find. Every such comparison below
 *    uses `IS DISTINCT FROM` / `IS NOT TRUE`, which are total.
 * 2. **Postgres sorts NULLs LAST on an ascending sort.** The backfill claim
 *    orders by `outbox_backfill_last_run_at ASC` precisely so an actor that has
 *    never run is picked first, so it must say `NULLS FIRST` explicitly or the
 *    never-run actors are served last — starved behind every actor that has run
 *    at least once.
 * 3. **Drizzle keys `set()` by column PROPERTY and silently ignores an unknown
 *    key.** A nested dot path (`'outboxBackfill.status'`) handed to `set()`
 *    updates nothing and throws nothing — an outbox marked permanently
 *    unavailable would be re-fetched forever. Every write below builds a typed
 *    `Partial<typeof federatedActors.$inferInsert>`, so a stale property name
 *    fails `tsc` instead of writing nothing.
 *
 * A note on shape: an optional field is assembled as a PRESENT key holding
 * `undefined` rather than being omitted. Nothing here reaches a wire contract
 * (`JSON.stringify` drops `undefined`), and every
 * reader is a property access, so the distinction is unobservable and the
 * assembly stays one flat object literal instead of fifteen conditional spreads.
 */

import { isLinkField, isPronounField } from '../../utils/federation/profileFieldLinks';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type Column,
  type SQL,
  max,
} from 'drizzle-orm';
import { qualified } from '@oxy.so/db';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import {
  ATPROTO_CHEAP_HISTORY_POSTS,
  atprotoCheapHistorySql,
  atprotoHistoryDueSql,
  federatedActorFields,
  federatedActors,
  federatedFollows,
  knownBlueskyActorSql,
} from '../schema/federation';
import {
  BRIDGY_BSKY_ACTOR_PREFIX,
  didFromBridgyActorUri,
} from '../../connectors/shared/bridgyActor';
import type {
  FederatedActorField,
  FederatedActorRecord,
  FederatedOutboxBackfillState,
  InstagramGraphSyncResult,
} from './actorRecord';

type ActorRow = typeof federatedActors.$inferSelect;
type ActorInsert = typeof federatedActors.$inferInsert;

/** `null` (what a nullable column reads as) → `undefined` (what the record carries). */
function optional<T>(value: T | null): T | undefined {
  return value === null ? undefined : value;
}

/** Rebuild the backfill cursor + counters from their flat columns. */
function assembleOutboxBackfill(row: ActorRow): FederatedOutboxBackfillState {
  return {
    status: optional(row.outboxBackfillStatus),
    outboxUrl: optional(row.outboxBackfillOutboxUrl),
    cursorUrl: optional(row.outboxBackfillCursorUrl),
    cursorItemOffset: row.outboxBackfillCursorItemOffset,
    processedCount: row.outboxBackfillProcessedCount,
    importedCount: row.outboxBackfillImportedCount,
    existingCount: row.outboxBackfillExistingCount,
    pageCount: row.outboxBackfillPageCount,
    lockedUntil: optional(row.outboxBackfillLockedUntil),
    lastRunAt: optional(row.outboxBackfillLastRunAt),
    completedAt: optional(row.outboxBackfillCompletedAt),
    lastError: optional(row.outboxBackfillLastError),
  };
}

/** Turn one `federated_actors` row into the record consumers read. */
export function assembleActorRecord(row: ActorRow): FederatedActorRecord {
  return {
    id: row.id,
    protocol: row.protocol,
    uri: row.uri,
    username: row.username,
    domain: row.domain,
    acct: row.acct,
    networkAcct: optional(row.networkAcct),
    summary: optional(row.summary),
    avatarUrl: optional(row.avatarUrl),
    headerUrl: optional(row.headerUrl),
    inboxUrl: optional(row.inboxUrl),
    outboxUrl: optional(row.outboxUrl),
    sharedInboxUrl: optional(row.sharedInboxUrl),
    followersUrl: optional(row.followersUrl),
    followingUrl: optional(row.followingUrl),
    publicKeyPem: optional(row.publicKeyPem),
    publicKeyId: optional(row.publicKeyId),
    type: row.type,
    manuallyApprovesFollowers: row.manuallyApprovesFollowers,
    discoverable: row.discoverable,
    memorial: row.memorial,
    suspended: row.suspended,
    featuredUrl: optional(row.featuredUrl),
    featuredTagsUrl: optional(row.featuredTagsUrl),
    alsoKnownAs: optional(row.alsoKnownAs),
    movedTo: optional(row.movedTo),
    remoteCreatedAt: optional(row.remoteCreatedAt),
    followersCount: row.followersCount,
    followingCount: row.followingCount,
    postsCount: row.postsCount,
    oxyUserId: optional(row.oxyUserId),
    lastFetchedAt: optional(row.lastFetchedAt),
    lastOutboxSyncAt: optional(row.lastOutboxSyncAt),
    outboxBackfill: assembleOutboxBackfill(row),
    instagramGraphSyncedAt: optional(row.instagramGraphSyncedAt),
    instagramGraphLastResult: optional(row.instagramGraphLastResult),
    instagramGraphUserId: optional(row.instagramGraphUserId),
    instagramGraphHistoryDepth: optional(row.instagramGraphHistoryDepth),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Load one actor by its protocol URI (AP actor URI, or atproto DID). */
export async function findActorByUri(
  uri: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorRecord | null> {
  const [row] = await db
    .select()
    .from(federatedActors)
    .where(eq(federatedActors.uri, uri))
    .limit(1);
  return row ? assembleActorRecord(row) : null;
}

/** Load one actor by its row id. */
export async function findActorById(
  id: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorRecord | null> {
  const [row] = await db.select().from(federatedActors).where(eq(federatedActors.id, id)).limit(1);
  return row ? assembleActorRecord(row) : null;
}

/**
 * Load one actor by the Oxy account minted for it.
 *
 * `federated_actors.oxy_user_id` is NOT unique — a re-resolved actor can leave a
 * second row pointing at the same Oxy account — so this returns the most recently
 * fetched one, which is the row the resolver has been keeping current — answered
 * deliberately rather than by whatever an index scan reaches first.
 */
export async function findActorByOxyUserId(
  oxyUserId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorRecord | null> {
  const [row] = await db
    .select()
    .from(federatedActors)
    .where(eq(federatedActors.oxyUserId, oxyUserId))
    .orderBy(sql`${federatedActors.lastFetchedAt} desc nulls last`, desc(federatedActors.id))
    .limit(1);
  return row ? assembleActorRecord(row) : null;
}

/** Load one actor by its `publicKey.id` — the HTTP-signature key resolution. */
export async function findActorByPublicKeyId(
  keyId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorRecord | null> {
  const [row] = await db
    .select()
    .from(federatedActors)
    .where(eq(federatedActors.publicKeyId, keyId))
    .limit(1);
  return row ? assembleActorRecord(row) : null;
}

/** Load actors by protocol URI. Returns only the ones that exist, in no particular order. */
export async function findActorsByUris(
  uris: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorRecord[]> {
  if (uris.length === 0) return [];
  const rows = await db
    .select()
    .from(federatedActors)
    .where(inArray(federatedActors.uri, [...uris]));
  return rows.map(assembleActorRecord);
}

/**
 * `uri → oxyUserId` for the actors among `uris` that are linked to an Oxy user —
 * "is this account known here", without minting anything. Projected: a remote
 * engagement list names hundreds of accounts and needs only the id.
 */
export async function findKnownOxyUserIdsByActorUris(
  uris: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, string>> {
  const known = new Map<string, string>();
  if (uris.length === 0) return known;
  const rows = await db
    .select({ uri: federatedActors.uri, oxyUserId: federatedActors.oxyUserId })
    .from(federatedActors)
    .where(
      and(
        inArray(federatedActors.uri, [...uris]),
        isNotNull(federatedActors.oxyUserId),
        eq(federatedActors.suspended, false),
      ),
    );
  for (const row of rows) if (row.oxyUserId) known.set(row.uri, row.oxyUserId);
  return known;
}

/** One Bluesky account known here: its actor URI (a DID, or its Bridgy Fed actor URI) and Oxy user. */
export interface KnownBlueskyAccountRow {
  uri: string;
  oxyUserId: string;
}

/**
 * Every Bluesky account known here — linked to an Oxy user and not suspended —
 * stored natively (`protocol = 'atproto'`, uri = DID) or through Bridgy Fed
 * (`domain = bsky.brid.gy`, uri = `https://bsky.brid.gy/ap/<did>`), so the
 * Jetstream handlers can hold the set in memory instead of asking per event.
 *
 * Served by `federated_actors_known_bluesky_idx`, whose predicate is exactly
 * {@link knownBlueskyActorSql} and whose keys are the two columns read: an
 * index-only scan. It was a bitmap heap scan of the whole table — every one of
 * its ~117k pages read every five minutes, and written back dirty, which pushed
 * the rest of Mention's working set out of the buffer cache.
 *
 * The bridge host is the index's literal, so a caller can no longer pass
 * another; {@link BRIDGY_FED_BSKY_DOMAIN} is the only bridge there is.
 */
export async function findKnownBlueskyAccounts(
  db: DatabaseOrTransaction = getDb(),
): Promise<KnownBlueskyAccountRow[]> {
  const rows = await db
    .select({ uri: federatedActors.uri, oxyUserId: federatedActors.oxyUserId })
    .from(federatedActors)
    .where(knownBlueskyActorSql(federatedActors));
  return rows.flatMap((row) => (row.oxyUserId ? [{ uri: row.uri, oxyUserId: row.oxyUserId }] : []));
}

/**
 * `acct → oxyUserId` for a set of accts, in ONE indexed query — the typed-handle
 * mentions of a post (`@bob@remote.tld`). Projected: the caller needs the id
 * and nothing else. An acct we do not store, or one not yet linked to an Oxy
 * user, is simply absent.
 *
 * An acct names an actor by EITHER spelling: the `acct` it is addressed by, or
 * the `networkAcct` of the network it belongs to. A bridged account is stored
 * under its transport (`cloudflare@bird.makeup`) yet is `cloudflare@x.com` to
 * every reader, so a handle typed the way readers know it must find it. The
 * result is keyed by the spelling that was ASKED, and a direct `acct` match wins
 * over a network one.
 */
export async function findActorOxyUserIdsByAccts(
  accts: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, string>> {
  if (accts.length === 0) return new Map();
  const asked = new Set(accts);
  const rows = await db
    .select({
      acct: federatedActors.acct,
      networkAcct: federatedActors.networkAcct,
      oxyUserId: federatedActors.oxyUserId,
    })
    .from(federatedActors)
    .where(
      or(
        inArray(federatedActors.acct, [...accts]),
        inArray(federatedActors.networkAcct, [...accts]),
      ),
    );
  const out = new Map<string, string>();
  for (const row of rows) {
    if (!row.oxyUserId) continue;
    if (row.acct && asked.has(row.acct)) out.set(row.acct, row.oxyUserId);
  }
  for (const row of rows) {
    if (
      row.oxyUserId &&
      row.networkAcct &&
      asked.has(row.networkAcct) &&
      !out.has(row.networkAcct)
    ) {
      out.set(row.networkAcct, row.oxyUserId);
    }
  }
  return out;
}

/**
 * Just the two inbox columns, for a set of actor URIs — the follower fan-out.
 *
 * Projected rather than assembled: this runs once per outbound activity with one
 * URI per accepted follower, and every other column (the bio, the profile URLs,
 * the whole backfill cursor) would be read and discarded on a path whose entire
 * job is picking a URL to POST to.
 */
export async function findActorInboxesByUris(
  uris: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Array<{ sharedInboxUrl?: string; inboxUrl?: string }>> {
  if (uris.length === 0) return [];
  const rows = await db
    .select({
      sharedInboxUrl: federatedActors.sharedInboxUrl,
      inboxUrl: federatedActors.inboxUrl,
    })
    .from(federatedActors)
    .where(inArray(federatedActors.uri, [...uris]));
  return rows.map((row) => ({
    sharedInboxUrl: optional(row.sharedInboxUrl),
    inboxUrl: optional(row.inboxUrl),
  }));
}

/** Load actors by the Oxy accounts minted for them. */
export async function findActorsByOxyUserIds(
  oxyUserIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorRecord[]> {
  if (oxyUserIds.length === 0) return [];
  const rows = await db
    .select()
    .from(federatedActors)
    .where(inArray(federatedActors.oxyUserId, [...oxyUserIds]));
  return rows.map(assembleActorRecord);
}

/**
 * Load one actor by EITHER its canonical URI or its webfinger acct.
 *
 * The follow route accepts whichever spelling the client had, so the lookup has
 * to try both before deciding the stored row does not exist.
 */
export async function findActorByUriOrAcct(
  value: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorRecord | null> {
  const [row] = await db
    .select()
    .from(federatedActors)
    .where(or(eq(federatedActors.uri, value), eq(federatedActors.acct, value)))
    .limit(1);
  return row ? assembleActorRecord(row) : null;
}

/** Load one actor by its webfinger acct (`user@domain`). */
export async function findActorByAcct(
  acct: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorRecord | null> {
  const [row] = await db
    .select()
    .from(federatedActors)
    .where(eq(federatedActors.acct, acct))
    .limit(1);
  return row ? assembleActorRecord(row) : null;
}

/**
 * The row holding a handle under EITHER unique constraint a rename can collide
 * with: `acct`, or `(domain, username)`. Other than `exceptUri`, which is the
 * actor trying to take the handle.
 */
export async function findOtherActorHoldingHandle(
  handle: { acct: string; domain: string; username: string },
  exceptUri: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorRecord | null> {
  const [row] = await db
    .select()
    .from(federatedActors)
    .where(
      and(
        or(
          eq(federatedActors.acct, handle.acct),
          and(
            eq(federatedActors.domain, handle.domain),
            eq(federatedActors.username, handle.username),
          ),
        ),
        ne(federatedActors.uri, exceptUri),
      ),
    )
    .limit(1);
  return row ? assembleActorRecord(row) : null;
}

/**
 * Give up a gone actor's handle so a live actor can take it.
 *
 * The row keeps its URI (and everything keyed on it); only `username` and
 * `acct` move to a spelling no WebFinger handle can have, derived from the row
 * id so it is unique. Refused unless the row is tombstoned: a live actor's
 * handle is never released here.
 */
export async function releaseGoneActorHandle(
  actorId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const rows = await db
    .update(federatedActors)
    .set({
      username: sql`${federatedActors.username} || '~gone-' || ${federatedActors.id}`,
      acct: sql`${federatedActors.username} || '~gone-' || ${federatedActors.id} || '@' || ${federatedActors.domain}`,
      updatedAt: new Date(),
    })
    .where(and(eq(federatedActors.id, actorId), eq(federatedActors.suspended, true)))
    .returning({ id: federatedActors.id });
  return rows.length > 0;
}

/** What a maintenance sweep narrows its scan to. Every field is ANDed. */
export interface ActorScanFilter {
  protocol?: FederatedActorRecord['protocol'];
  /**
   * Every protocol EXCEPT this one.
   *
   * Pre-atproto rows carried no protocol; the
   * column is `NOT NULL DEFAULT 'activitypub'`, so `<> 'atproto'` is total here
   * and covers that population; the NULL `<>` trap that bites elsewhere in
   * this file does not, because there is no NULL to swallow the comparison.
   */
  protocolNot?: FederatedActorRecord['protocol'];
  /** Actors that advertise a banner (a non-empty `header_url`). */
  hasHeaderUrl?: boolean;
  /** Actors linked to an Oxy account (a non-empty `oxy_user_id`). */
  hasOxyUserId?: boolean;
  suspended?: boolean;
  /**
   * Actors the remote reports as having no posts.
   *
   * `posts_count` is NULL when UNKNOWN, which is not "no posts", so `= 0`
   * deliberately matches only a reported zero.
   */
  zeroPostsCount?: boolean;
  /** Narrow to ONE actor by its canonical protocol URI. */
  uri?: string;
  /** Narrow to ONE actor, matched on either spelling of its identifier. */
  uriOrAcct?: string;
}

function scanClauses(filter: ActorScanFilter): SQL[] {
  const clauses: SQL[] = [];
  if (filter.protocol !== undefined) clauses.push(eq(federatedActors.protocol, filter.protocol));
  if (filter.protocolNot !== undefined)
    clauses.push(ne(federatedActors.protocol, filter.protocolNot));
  if (filter.suspended !== undefined) clauses.push(eq(federatedActors.suspended, filter.suspended));
  if (filter.zeroPostsCount) clauses.push(eq(federatedActors.postsCount, 0));
  if (filter.uri !== undefined) clauses.push(eq(federatedActors.uri, filter.uri));
  // `{ $type: 'string', $ne: '' }` — present, a string, and not empty. `IS NOT
  // NULL` covers the first two (the column is `text`, so a present value IS a
  // string), and the `<> ''` is only reachable once the NULL is excluded, which
  // is why the two are written in this order rather than as one comparison.
  if (filter.hasHeaderUrl) {
    clauses.push(and(isNotNull(federatedActors.headerUrl), ne(federatedActors.headerUrl, ''))!);
  }
  if (filter.hasOxyUserId) {
    clauses.push(and(isNotNull(federatedActors.oxyUserId), ne(federatedActors.oxyUserId, ''))!);
  }
  if (filter.uriOrAcct !== undefined) {
    clauses.push(
      or(eq(federatedActors.uri, filter.uriOrAcct), eq(federatedActors.acct, filter.uriOrAcct))!,
    );
  }
  return clauses;
}

/** How many actors a scan will visit. */
export async function countActors(
  filter: ActorScanFilter,
  db: DatabaseOrTransaction = getDb(),
): Promise<number> {
  const clauses = scanClauses(filter);
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(federatedActors)
    .where(clauses.length > 0 ? and(...clauses) : undefined);
  return row?.count ?? 0;
}

/**
 * One page of a full scan, keyed on `id`.
 *
 * `ORDER BY id ASC` is correct here and is NOT the chronological-ordering trap
 * the schema conventions warn about. The primary key is `text` holding a 24-char
 * ObjectId hex for pre-cutover rows and a uuid v7 for later ones, so `id` order
 * is not TIME order — but a sweep does not want time order, it wants a stable
 * TOTAL order so its cursor can neither revisit nor skip a row, and lexicographic
 * order over a text primary key is exactly that. A query that needs chronology
 * must order by a timestamp column instead.
 */
export async function scanActors(
  filter: ActorScanFilter,
  page: { afterId?: string; limit: number },
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorRecord[]> {
  const clauses = scanClauses(filter);
  if (page.afterId !== undefined) clauses.push(gt(federatedActors.id, page.afterId));

  const rows = await db
    .select()
    .from(federatedActors)
    .where(clauses.length > 0 ? and(...clauses) : undefined)
    .orderBy(asc(federatedActors.id))
    .limit(page.limit);
  return rows.map(assembleActorRecord);
}

/** The verified-links rows of one actor, in the order the remote profile lists them. */
export async function loadActorFields(
  actorId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedActorField[]> {
  const rows = await db
    .select()
    .from(federatedActorFields)
    .where(eq(federatedActorFields.actorId, actorId))
    .orderBy(asc(federatedActorFields.position));
  return rows.map((row) => ({
    name: row.name,
    value: row.value,
    verifiedAt: optional(row.verifiedAt),
  }));
}

/**
 * The ActivityPub actor types the schema's CHECK constraint admits, and the one
 * anything else becomes.
 *
 * This narrowing has to happen, because the alternative is worse. A remote can
 * send any string as its type: `type: "Bot"`, `"Hubzilla"`,
 * anything. `federated_actors_type_check` rejects those, and a rejected upsert
 * fails `fetchRemoteActor`, which means the actor never resolves, no inbound
 * activity from that instance can ever be attributed, and the only symptom is
 * federation quietly not working with that server.
 *
 * `'Person'` is the schema default and what every consumer already treats an
 * unrecognized actor as — the Stage-A classifier's bot signal is the only reader
 * of `type` at all, and it tests for the specific types it knows.
 *
 * **The information is lost, and the backfill's enum audit is where it surfaces.**
 * Every remote type outside this set becomes `Person` from here on, so the audit
 * that runs against production before the cutover is the ONE place the real
 * distribution appears — a `Hubzilla` or a `Bot` in that report is this decision,
 * not an oversight, and does not need re-investigating.
 */
const ACTOR_TYPES: ReadonlySet<string> = new Set<FederatedActorRecord['type']>([
  'Person',
  'Service',
  'Application',
  'Group',
  'Organization',
]);

function normalizeActorType(type: string): FederatedActorRecord['type'] {
  return ACTOR_TYPES.has(type) ? (type as FederatedActorRecord['type']) : 'Person';
}

/** Every column the actor resolver's upsert writes, minus the `fields` table. */
export interface ActorUpsertColumns {
  protocol: FederatedActorRecord['protocol'];
  username: string;
  domain: string;
  acct: string;
  /**
   * Only a BRIDGED actor carries one. Absent means "not bridged", and the upsert
   * writes it as NULL for exactly that reason: a row that STOPPED being bridged
   * — a bridge dropped from the policy, or an actor that no longer satisfies its
   * rule — must not keep claiming an identity it no longer derives.
   */
  networkAcct?: string;
  summary?: string;
  avatarUrl?: string;
  headerUrl?: string;
  inboxUrl?: string;
  outboxUrl?: string;
  sharedInboxUrl?: string;
  followersUrl?: string;
  followingUrl?: string;
  publicKeyPem?: string;
  publicKeyId?: string;
  /** Free-form as the remote sent it; narrowed by {@link normalizeActorType}. */
  type: string;
  manuallyApprovesFollowers: boolean;
  discoverable: boolean;
  /**
   * The ActivityPub `indexable` the origin sent. Absent is "no statement" and is
   * stored as NULL — what it MEANS is decided by {@link federatedSearchOptOutSql}.
   */
  indexable?: boolean;
  /** Bluesky's `!no-unauthenticated` self-label. Absent is false. */
  requiresSignIn?: boolean;
  memorial: boolean;
  suspended: boolean;
  featuredUrl?: string;
  featuredTagsUrl?: string;
  alsoKnownAs?: string[];
  remoteCreatedAt?: Date;
  /**
   * Remote aggregate counts, with `@oxy.so/federation`'s three meanings: a
   * number is the remote's figure (0 is a real zero), `null` is definitively
   * UNKNOWN (hidden or absent collection), and an ABSENT value is a refresh that
   * could not tell — which keeps whatever the row already holds.
   */
  followersCount?: number | null;
  followingCount?: number | null;
  postsCount?: number | null;
  lastFetchedAt: Date;
}

const REMOTE_COUNT_COLUMNS = ['followersCount', 'followingCount', 'postsCount'] as const;

/** How {@link upsertActor} treats a refresh that changes nothing. */
export interface ActorUpsertOptions {
  /**
   * Write nothing (the row, its links, `last_fetched_at`) when the stored row
   * already says all of this and was fetched within this long. For a source that
   * is polled; absent, every upsert writes.
   */
  skipUnchangedWithinMs?: number;
}

/** Column equality as the database would judge it: dates by instant, arrays by value. */
function sameColumnValue(stored: unknown, next: unknown): boolean {
  if (stored instanceof Date || next instanceof Date) {
    return stored instanceof Date && next instanceof Date && stored.getTime() === next.getTime();
  }
  if (Array.isArray(stored) || Array.isArray(next)) {
    return (
      Array.isArray(stored) &&
      Array.isArray(next) &&
      stored.length === next.length &&
      stored.every((item, index) => sameColumnValue(item, next[index]))
    );
  }
  return stored === next;
}

/** The stored row when an upsert of `values` would change nothing but its fetch stamp. */
async function findUnchangedActor(
  values: ActorInsert & { uri: string; lastFetchedAt: Date },
  keptColumns: readonly string[],
  fields: readonly FederatedActorField[],
  withinMs: number,
  db: DatabaseOrTransaction,
): Promise<ActorRow | undefined> {
  const [row] = await db
    .select()
    .from(federatedActors)
    .where(eq(federatedActors.uri, values.uri))
    .limit(1);
  const fetchedAt = row?.lastFetchedAt?.getTime();
  if (!row || fetchedAt === undefined) return undefined;
  if (values.lastFetchedAt.getTime() - fetchedAt >= withinMs) return undefined;
  const changed = Object.entries(values).some(
    ([column, value]) =>
      column !== 'lastFetchedAt' &&
      !keptColumns.includes(column) &&
      !sameColumnValue(row[column as keyof ActorRow], value),
  );
  if (changed) return undefined;
  const storedFields = await loadActorFields(row.id, db);
  const sameFields =
    storedFields.length === fields.length &&
    fields.every((field, position) => {
      const stored = storedFields[position];
      return (
        stored?.name === field.name &&
        stored.value === field.value &&
        stored.verifiedAt?.getTime() === field.verifiedAt?.getTime()
      );
    });
  return sameFields ? row : undefined;
}

/**
 * Create-or-update the actor cache row keyed by `uri`, replacing its verified
 * links, and return the whole record.
 *
 * `ON CONFLICT (uri) DO UPDATE` rather than a read-then-branch, so two inbound
 * activities from the same first-seen actor cannot both decide to insert.
 *
 * The fields table is delete-then-insert inside the same transaction: it carries
 * `UNIQUE (actor_id, position)`, so a profile that REORDERED its links collides
 * with itself mid-update unless the old rows are gone first. Passing an empty
 * list therefore CLEARS the links, which is what a profile that removed all of
 * them means — matching the `$set: { fields: [...] }` it replaces.
 *
 * When a DIFFERENT uri already holds this `acct` (or `(domain, username)`)
 * the unique constraints raise a duplicate-key error, and the actor resolver's caller treats it as a failed resolution.
 * That is deliberate — silently taking the handle from another row would let one
 * remote instance hijack another's cached identity.
 */
export async function upsertActor(
  uri: string,
  columns: ActorUpsertColumns,
  fields: readonly FederatedActorField[],
  db: DatabaseOrTransaction = getDb(),
  options: ActorUpsertOptions = {},
): Promise<FederatedActorRecord | null> {
  // `null`, not `undefined`: drizzle SKIPS an `undefined` property in `set()`,
  // so an absent value would LEAVE the previous one in place. A remote that
  // removed its header image, its featured collection or its public key must end
  // up with the column cleared, not with a stale value that outlives the change.
  const values = {
    protocol: columns.protocol,
    uri,
    username: columns.username,
    domain: columns.domain,
    acct: columns.acct,
    networkAcct: columns.networkAcct ?? null,
    summary: columns.summary ?? null,
    avatarUrl: columns.avatarUrl ?? null,
    headerUrl: columns.headerUrl ?? null,
    inboxUrl: columns.inboxUrl ?? null,
    outboxUrl: columns.outboxUrl ?? null,
    sharedInboxUrl: columns.sharedInboxUrl ?? null,
    followersUrl: columns.followersUrl ?? null,
    followingUrl: columns.followingUrl ?? null,
    publicKeyPem: columns.publicKeyPem ?? null,
    publicKeyId: columns.publicKeyId ?? null,
    type: normalizeActorType(columns.type),
    manuallyApprovesFollowers: columns.manuallyApprovesFollowers,
    discoverable: columns.discoverable,
    // Written on every refresh, so an account that withdraws an opt-in (or an
    // opt-out) is read the way it is now, not the way it once was.
    indexable: columns.indexable ?? null,
    requiresSignIn: columns.requiresSignIn ?? false,
    memorial: columns.memorial,
    suspended: columns.suspended,
    featuredUrl: columns.featuredUrl ?? null,
    featuredTagsUrl: columns.featuredTagsUrl ?? null,
    alsoKnownAs: columns.alsoKnownAs ?? null,
    remoteCreatedAt: columns.remoteCreatedAt ?? null,
    // A first insert records an unreadable count as unknown…
    followersCount: columns.followersCount ?? null,
    followingCount: columns.followingCount ?? null,
    postsCount: columns.postsCount ?? null,
    lastFetchedAt: columns.lastFetchedAt,
  } satisfies ActorInsert;
  // …but an UPDATE must not: a count this refresh could not read is left out of
  // `set()`, so one timeout does not erase a total we already knew. This is the
  // one deliberate exception to the `null`-not-`undefined` rule above.
  const keepStoredCounts = REMOTE_COUNT_COLUMNS.filter((column) => columns[column] === undefined);

  // A field that is a link is the account's profile link (Oxy holds it with the
  // native links), and a pronoun field is its structured pronoun, so neither is
  // kept again as a metadata row.
  const metadataFields = fields.filter(
    (field) => !isLinkField(field.value) && !isPronounField(field.name),
  );

  if (options.skipUnchangedWithinMs !== undefined) {
    const unchanged = await findUnchangedActor(
      values,
      keepStoredCounts,
      metadataFields,
      options.skipUnchangedWithinMs,
      db,
    );
    if (unchanged) return assembleActorRecord(unchanged);
  }

  const write = async (tx: DatabaseOrTransaction): Promise<ActorRow | undefined> => {
    // `oxy_user_id` is deliberately NOT in either half: it is stamped by
    // `setActorOxyUserId` AFTER the identity bridge resolves, and a refresh that
    // re-wrote it from an upsert payload that never carries it would clear the
    // link on every actor refresh.
    const { uri: _conflictKey, ...allColumns } = values;
    const updatable: Partial<typeof allColumns> = { ...allColumns };
    for (const column of keepStoredCounts) delete updatable[column];
    const [row] = await tx
      .insert(federatedActors)
      .values(values)
      .onConflictDoUpdate({
        target: federatedActors.uri,
        set: { ...updatable, updatedAt: new Date() },
      })
      .returning();
    if (!row) return undefined;

    await tx.delete(federatedActorFields).where(eq(federatedActorFields.actorId, row.id));
    if (metadataFields.length > 0) {
      await tx.insert(federatedActorFields).values(
        metadataFields.map((field, position) => ({
          actorId: row.id,
          position,
          name: field.name,
          value: field.value,
          verifiedAt: field.verifiedAt ?? null,
        })),
      );
    }
    return row;
  };

  // A caller already inside a transaction passes its handle; a `Transaction` has
  // no `.transaction`, so the nesting is decided by the type rather than a probe.
  const row = 'transaction' in db ? await db.transaction(write) : await write(db);
  return row ? assembleActorRecord(row) : null;
}

/**
 * When Mention began storing an actor's `indexable` (migration 0111, deployed
 * 2026-11-04). A NULL on a row not read since says nothing about the origin.
 */
export const INDEXABLE_RECORDED_SINCE = '2026-11-05T00:00:00.000Z';

/**
 * The ONE definition of a federated actor row whose origin keeps it out of
 * search engines:
 *
 * - it hides from signed-out readers (`requires_sign_in`), and a crawler is one;
 * - it is not `discoverable`;
 * - it states `indexable: false`;
 * - it is an ActivityPub actor whose `indexable` Mention has never read: NULL on
 *   a row last fetched before {@link INDEXABLE_RECORDED_SINCE}, until a refresh.
 *
 * An actor that was read and states no `indexable` at all is indexable when it
 * is `discoverable`. atproto and Instagram make no `indexable` statement.
 *
 * Every reference is `qualified()`, because this runs inside a correlated
 * subquery (see {@link federatedSearchOptOutExists}).
 */
function federatedSearchOptOutSql(): SQL {
  return sql`(${qualified(federatedActors.requiresSignIn)}
    or not ${qualified(federatedActors.discoverable)}
    or ${qualified(federatedActors.indexable)} is false
    or (${qualified(federatedActors.protocol)} = 'activitypub'
      and ${qualified(federatedActors.indexable)} is null
      and (${qualified(federatedActors.lastFetchedAt)} is null
        or ${qualified(federatedActors.lastFetchedAt)} < ${INDEXABLE_RECORDED_SINCE}::timestamptz)))`;
}

/**
 * SQL: a federated actor behind the Oxy account in `oxyUserId` (an OUTER query's
 * column) is kept out of search engines by its origin. Any one of an account's
 * actor rows opting out is enough — two transports of one person must not let
 * the louder one override the quieter one.
 */
export function federatedSearchOptOutExists(oxyUserId: Column): SQL {
  return sql`exists (select 1 from ${federatedActors}
    where ${qualified(federatedActors.oxyUserId)} = ${qualified(oxyUserId)}
      and ${federatedSearchOptOutSql()})`;
}

/** What a federated account's origin withholds from the open web. */
export interface FederatedVisibilityOptOuts {
  /** Signed-out readers see neither the profile nor its posts. */
  requiresSignIn: boolean;
  /** Search engines may not index it ({@link federatedSearchOptOutSql}). */
  searchOptOut: boolean;
}

/**
 * The origin-side opt-outs of each of these Oxy accounts that is a federated
 * account, keyed by Oxy id. A local account (no actor row) is absent: it has
 * nothing to opt out of here, its own settings decide.
 */
export async function findFederatedVisibilityOptOuts(
  oxyUserIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, FederatedVisibilityOptOuts>> {
  if (oxyUserIds.length === 0) return new Map();
  const rows = await db
    .select({
      oxyUserId: federatedActors.oxyUserId,
      requiresSignIn: sql<boolean>`bool_or(${qualified(federatedActors.requiresSignIn)})`,
      searchOptOut: sql<boolean>`bool_or(${federatedSearchOptOutSql()})`,
    })
    .from(federatedActors)
    .where(inArray(federatedActors.oxyUserId, [...oxyUserIds]))
    .groupBy(federatedActors.oxyUserId);
  return new Map(
    rows.flatMap((row) =>
      row.oxyUserId
        ? [
            [
              row.oxyUserId,
              { requiresSignIn: row.requiresSignIn, searchOptOut: row.searchOptOut },
            ] as const,
          ]
        : [],
    ),
  );
}

/** Stamp the resolved Oxy user id onto an actor row. */
export async function setActorOxyUserId(
  actorId: string,
  oxyUserId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedActors)
    .set({ oxyUserId, updatedAt: new Date() })
    .where(eq(federatedActors.id, actorId));
}

/**
 * Record that the actor at `uri` moved to `movedTo`. Idempotent; returns whether
 * a row matched. The caller verifies the move first — see `recordRemoteMove`.
 */
export async function setActorMovedTo(
  uri: string,
  movedTo: string | null,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const rows = await db
    .update(federatedActors)
    .set({ movedTo, updatedAt: new Date() })
    .where(eq(federatedActors.uri, uri))
    .returning({ id: federatedActors.id });
  return rows.length > 0;
}

/**
 * Mark a permanently-gone actor suspended and return the Oxy account it linked
 * to, or `null` when no row matched.
 */
export async function tombstoneActor(
  uri: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<{ oxyUserId?: string } | null> {
  const [row] = await db
    .update(federatedActors)
    .set({ suspended: true, updatedAt: new Date() })
    .where(eq(federatedActors.uri, uri))
    .returning({ oxyUserId: federatedActors.oxyUserId });
  return row ? { oxyUserId: optional(row.oxyUserId) } : null;
}

/**
 * Record that an actor's outbox is permanently unavailable, and CLEAR
 * `last_outbox_sync_at`.
 *
 * Clearing the cooldown stamp is the whole point of the second half: the stamp is
 * what makes an empty first sync permanent (`AGENTS.md`, "silent sticky
 * outage"), and once the outbox is known unavailable the profile-sync path must
 * stop reporting the feed as `pending` rather than keep waiting on a collection
 * that will never answer.
 */
export async function markOutboxBackfillUnavailable(
  actorId: string,
  outboxUrl: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const now = new Date();
  await db
    .update(federatedActors)
    .set({
      outboxBackfillStatus: 'unavailable',
      outboxBackfillOutboxUrl: outboxUrl,
      outboxBackfillProcessedCount: 0,
      outboxBackfillImportedCount: 0,
      outboxBackfillExistingCount: 0,
      outboxBackfillPageCount: 0,
      outboxBackfillLastRunAt: now,
      outboxBackfillCompletedAt: now,
      outboxBackfillCursorUrl: null,
      outboxBackfillLockedUntil: null,
      outboxBackfillLastError: null,
      lastOutboxSyncAt: null,
      updatedAt: now,
    })
    .where(eq(federatedActors.id, actorId));
}

/** Stamp "we tried to import this actor's posts just now" — the sync cooldown. */
export async function stampLastOutboxSyncAt(
  actorId: string,
  at: Date = new Date(),
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedActors)
    .set({ lastOutboxSyncAt: at, updatedAt: new Date() })
    .where(eq(federatedActors.id, actorId));
}

/**
 * Stamp a finished read of a Bluesky account that started when its stamp was
 * `startedFrom`. A catch-up requested while it ran stays: the page it read may
 * not have held that post.
 */
export async function stampAtprotoRead(
  actorId: string,
  startedFrom: Date | null | undefined,
  at: Date = new Date(),
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedActors)
    .set({ lastOutboxSyncAt: at, updatedAt: new Date() })
    .where(
      and(
        eq(federatedActors.id, actorId),
        or(
          isNull(federatedActors.lastOutboxSyncAt),
          gte(federatedActors.lastOutboxSyncAt, CATCH_UP_CEILING),
          // The request this read was made for is answered by it.
          startedFrom ? eq(federatedActors.lastOutboxSyncAt, startedFrom) : undefined,
        ),
      ),
    );
}

/**
 * Claim the atproto profile-graph sync for one actor, at most once per cooldown
 * window across every task.
 *
 * The claim IS the write: a conditional `UPDATE … RETURNING` whose predicate
 * carries the cooldown and the lease, so the row count answers "did I get it".
 * A read-then-write would let several concurrent public profile-feed requests
 * each see a free lease and fan out duplicate starter-pack and feed-resolution
 * jobs — which is the exact cost this exists to bound.
 *
 * `uri` is in the predicate as well as `id`: the caller resolved the DID before
 * awaiting, and an actor re-resolved onto a different identity in between must
 * not have work done under the id the caller still holds.
 *
 * @returns `true` when this caller owns the lease and must release it.
 */
export async function claimAtprotoGraphSync(
  actorId: string,
  uri: string,
  now: Date,
  cooldownCutoff: Date,
  staleLeaseCutoff: Date,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const claimed = await db
    .update(federatedActors)
    .set({ atprotoGraphSyncStartedAt: now, updatedAt: new Date() })
    .where(
      and(
        eq(federatedActors.id, actorId),
        eq(federatedActors.uri, uri),
        eq(federatedActors.protocol, 'atproto'),
        isNotNull(federatedActors.oxyUserId),
        // Cooldown: never run, or last completed long enough ago.
        or(
          isNull(federatedActors.lastAtprotoGraphSyncAt),
          lte(federatedActors.lastAtprotoGraphSyncAt, cooldownCutoff),
        ),
        // Lease: nobody holds it, or the holder died and its lease went stale.
        or(
          isNull(federatedActors.atprotoGraphSyncStartedAt),
          lte(federatedActors.atprotoGraphSyncStartedAt, staleLeaseCutoff),
        ),
      ),
    )
    .returning({ id: federatedActors.id });

  return claimed.length > 0;
}

/**
 * Release the lease taken by {@link claimAtprotoGraphSync}.
 *
 * `heldSince` is in the predicate so a caller whose lease already expired and
 * was re-claimed by somebody else cannot clear the NEW holder's lease on its way
 * out — the late finisher simply writes nothing.
 *
 * `completed: false` releases without stamping the cooldown, so a failed run is
 * retried on the next view rather than sitting out the full window.
 */
export async function releaseAtprotoGraphSync(
  actorId: string,
  heldSince: Date,
  completed: boolean,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedActors)
    .set({
      atprotoGraphSyncStartedAt: null,
      ...(completed ? { lastAtprotoGraphSyncAt: new Date() } : {}),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(federatedActors.id, actorId),
        eq(federatedActors.atprotoGraphSyncStartedAt, heldSince),
      ),
    );
}

/** The cutoffs a sync of each last-result tier must be older than to be due. */
export interface InstagramGraphDueCutoffs {
  /** A finished sync (`ok` / `error`). */
  due: Date;
  /** `not_business` / `identity_mismatch`: weekly. */
  notBusiness: Date;
  /** `deadline`: cut short, resumes soon. */
  shortRetry: Date;
}

/**
 * "This actor's Instagram Graph sync is due", as one predicate so the claim and
 * the periodic selection can never disagree about it.
 */
function instagramGraphDueSql(cutoffs: InstagramGraphDueCutoffs): SQL {
  const result = federatedActors.instagramGraphLastResult;
  const syncedAt = federatedActors.instagramGraphSyncedAt;
  return or(
    isNull(syncedAt),
    and(inArray(result, ['not_business', 'identity_mismatch']), lte(syncedAt, cutoffs.notBusiness)),
    and(eq(result, 'deadline'), lte(syncedAt, cutoffs.shortRetry)),
    and(
      sql`coalesce(${result} not in ('not_business', 'identity_mismatch', 'deadline'), true)`,
      lte(syncedAt, cutoffs.due),
    ),
  ) as SQL;
}

/**
 * Record how deep into an account's history a sync has walked — only ever
 * DEEPER, so a shallower later walk cannot re-open a finished backfill.
 */
export async function recordInstagramGraphHistoryDepth(
  actorId: string,
  depth: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedActors)
    .set({
      instagramGraphHistoryDepth: sql`greatest(coalesce(${federatedActors.instagramGraphHistoryDepth}, 0), ${depth})`,
      updatedAt: new Date(),
    })
    .where(eq(federatedActors.id, actorId));
}

/**
 * Pin the Instagram user id an actor's username answered with on its first
 * successful Graph sync. Only ever sets an EMPTY pin — an existing one is the
 * evidence a later mismatch is judged against, so it is never overwritten here.
 */
export async function pinInstagramGraphUserId(
  actorId: string,
  igUserId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedActors)
    .set({ instagramGraphUserId: igUserId, updatedAt: new Date() })
    .where(and(eq(federatedActors.id, actorId), isNull(federatedActors.instagramGraphUserId)));
}

/**
 * Claim the Instagram Graph post sync of one actor — the same conditional-UPDATE
 * cooldown + lease as {@link claimAtprotoGraphSync}, so concurrent profile views,
 * several API tasks and the periodic job cannot fan out duplicate Graph calls
 * against Meta's ~200 calls/hour budget. The row count IS the answer.
 *
 * `cooldown` gates a completed sync; a `not_business` or `identity_mismatch`
 * answer is gated by the (longer) `notBusiness` cutoff instead: an account that
 * is not a Business/Creator account stays that way for weeks, and a username now
 * naming a different Instagram account will not un-recycle itself in hours. A
 * run cut short by its deadline is gated by the short `shortRetry` cutoff.
 */
export async function claimInstagramGraphSync(
  actorId: string,
  now: Date,
  cutoffs: { cooldown: Date; notBusiness: Date; shortRetry: Date; staleLease: Date },
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const claimed = await db
    .update(federatedActors)
    .set({ instagramGraphSyncStartedAt: now, updatedAt: new Date() })
    .where(
      and(
        eq(federatedActors.id, actorId),
        isNotNull(federatedActors.oxyUserId),
        instagramGraphDueSql({
          due: cutoffs.cooldown,
          notBusiness: cutoffs.notBusiness,
          shortRetry: cutoffs.shortRetry,
        }),
        or(
          isNull(federatedActors.instagramGraphSyncStartedAt),
          lte(federatedActors.instagramGraphSyncStartedAt, cutoffs.staleLease),
        ),
      ),
    )
    .returning({ id: federatedActors.id });

  return claimed.length > 0;
}

/**
 * Release the lease taken by {@link claimInstagramGraphSync}. `result` stamps the
 * cooldown; `null` releases WITHOUT stamping (a skipped run — budget exhausted,
 * throttled — is retried at the next opportunity rather than sitting out the
 * window). `heldSince` keeps a late finisher from clearing a newer holder's lease.
 */
export async function releaseInstagramGraphSync(
  actorId: string,
  heldSince: Date,
  result: InstagramGraphSyncResult | null,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedActors)
    .set({
      instagramGraphSyncStartedAt: null,
      ...(result ? { instagramGraphSyncedAt: new Date(), instagramGraphLastResult: result } : {}),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(federatedActors.id, actorId),
        eq(federatedActors.instagramGraphSyncStartedAt, heldSince),
      ),
    );
}

/**
 * Store an actor's remote aggregate counts as the source reported them — for an
 * actor whose counts no actor-document refresh supplies (an `instagram-graph`
 * actor's arrive with its Graph post sync). `undefined` leaves a column alone.
 */
export async function setActorRemoteCounts(
  actorId: string,
  counts: { followersCount?: number; followingCount?: number; postsCount?: number },
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const set: Partial<ActorInsert> = {};
  if (counts.followersCount !== undefined) set.followersCount = counts.followersCount;
  if (counts.followingCount !== undefined) set.followingCount = counts.followingCount;
  if (counts.postsCount !== undefined) set.postsCount = counts.postsCount;
  if (Object.keys(set).length === 0) return;
  await db
    .update(federatedActors)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(federatedActors.id, actorId));
}

/** An actor the periodic Instagram Graph sync may pick up. */
export interface InstagramGraphSyncCandidate {
  id: string;
  uri: string;
}

/**
 * Instagram-identity actors with at least one ACCEPTED local follower whose
 * Graph sync is due, oldest (or never) synced first.
 *
 * "Instagram identity" is the same rule `identityDomainOfActor` applies — the
 * `network_acct` domain — plus every `instagram-graph` actor. The follower test is
 * an outbound follow edge (a local user following the remote actor) in
 * `accepted`, so an unconfirmed kilogram Follow does not cost Graph budget.
 */
export async function findInstagramGraphSyncCandidates(
  cutoffs: InstagramGraphDueCutoffs,
  limit: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<InstagramGraphSyncCandidate[]> {
  return db
    .select({ id: federatedActors.id, uri: federatedActors.uri })
    .from(federatedActors)
    .where(
      and(
        isNotNull(federatedActors.oxyUserId),
        eq(federatedActors.suspended, false),
        or(
          eq(federatedActors.protocol, 'instagram-graph'),
          sql`lower(split_part(${federatedActors.networkAcct}, '@', 2)) = 'instagram.com'`,
        ),
        instagramGraphDueSql(cutoffs),
        followedLocallySql(),
      ),
    )
    .orderBy(
      sql`${federatedActors.instagramGraphSyncedAt} asc nulls first`,
      asc(federatedActors.id),
    )
    .limit(limit);
}

/** A whitespace/markup normalization of one actor's stored remote text. */
export interface ActorTextPatch {
  username?: string;
  summary?: string;
  /** Per-position rewrites of the verified-links table. */
  fields?: ReadonlyArray<{ position: number; name?: string; value?: string }>;
}

/**
 * Rewrite an actor's normalized text, and its links' text, atomically.
 *
 * Addressed by POSITION rather than replacing the links wholesale, because `verified_at`
 * on an untouched row must survive a normalization pass. A position with no row
 * simply updates nothing.
 *
 * @returns whether anything was written, so a sweep can count rows rather than
 *   statements.
 */
export async function updateActorText(
  actorId: string,
  patch: ActorTextPatch,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const columns: Partial<ActorInsert> = {};
  if (patch.username !== undefined) columns.username = patch.username;
  if (patch.summary !== undefined) columns.summary = patch.summary;
  const fields = patch.fields ?? [];
  if (Object.keys(columns).length === 0 && fields.length === 0) return false;

  const write = async (tx: DatabaseOrTransaction): Promise<void> => {
    if (Object.keys(columns).length > 0) {
      await tx
        .update(federatedActors)
        .set({ ...columns, updatedAt: new Date() })
        .where(eq(federatedActors.id, actorId));
    }
    for (const field of fields) {
      const fieldColumns: Partial<typeof federatedActorFields.$inferInsert> = {};
      if (field.name !== undefined) fieldColumns.name = field.name;
      if (field.value !== undefined) fieldColumns.value = field.value;
      if (Object.keys(fieldColumns).length === 0) continue;
      await tx
        .update(federatedActorFields)
        .set(fieldColumns)
        .where(
          and(
            eq(federatedActorFields.actorId, actorId),
            eq(federatedActorFields.position, field.position),
          ),
        );
    }
  };

  if ('transaction' in db) {
    await db.transaction(write);
  } else {
    await write(db);
  }
  return true;
}

/** Delete actor caches while retaining legacy identity evidence as audit history. */
export async function deleteActorsByUris(
  uris: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<number> {
  if (uris.length === 0) return 0;
  return db.transaction(async (tx) => {
    const deleted = await tx
      .delete(federatedActors)
      .where(inArray(federatedActors.uri, [...uris]))
      .returning({ id: federatedActors.id });
    return deleted.length;
  });
}

/** What the stale-actor refresh needs to re-fetch a profile. */
export interface StaleActorRef {
  uri: string;
  acct: string;
  protocol: FederatedActorRecord['protocol'];
}

export interface StaleActorRefreshOptions {
  /** Remote accounts following a local one: eligible even without an Oxy account. */
  followerUris?: readonly string[];
  /** Accounts to leave out: their last refresh failed and their wait runs. */
  excludeUris?: readonly string[];
  /** Leave Bluesky accounts out: their connector is switched off. */
  skipAtproto?: boolean;
}

/**
 * Actors whose cached profile is stale AND that someone can still see: either
 * followed (in either direction) or resolved to an Oxy account, which means a
 * Mention user can land on the profile. A suspended actor is not one of them:
 * its origin answered that it is gone or suspended, and an `Update` from it is
 * what brings it back.
 *
 * The accounts local users follow are served first, longest-waiting first; then
 * everyone else (remote followers included), never-fetched first. The second part
 * is two statements so each is a bounded walk of
 * `federated_actors_last_fetched_at_idx` rather than a sort of the table.
 *
 * `last_fetched_at IS NULL` is spelled out beside the `<` comparison because a
 * never-fetched actor is the MOST stale, and `NULL < threshold` is NULL — not
 * true — so the comparison alone excludes exactly the rows that need it most.
 */
export async function findStaleActorsForRefresh(
  staleThreshold: Date,
  followedUris: readonly string[],
  limit: number,
  options: StaleActorRefreshOptions = {},
  db: DatabaseOrTransaction = getDb(),
): Promise<StaleActorRef[]> {
  const picked: StaleActorRef[] = [];
  const excluded = new Set(options.excludeUris ?? []);
  /**
   * `lt`, not a raw `sql` template, because the BIND is the whole problem. A raw
   * template has no column behind its parameters, so drizzle has nothing to apply
   * the column's encoder to and hands the `Date` straight to `postgres.js`, which
   * wants a string and throws. This job failed on every tick for weeks that way.
   */
  const olderThanThreshold = lt(federatedActors.lastFetchedAt, staleThreshold);
  const stale = or(olderThanThreshold, isNull(federatedActors.lastFetchedAt));

  const take = async (where: SQL | undefined, order: SQL[]): Promise<void> => {
    if (picked.length >= limit) return;
    const taken = [...excluded, ...picked.map((actor) => actor.uri)];
    const rows = await db
      .select({
        uri: federatedActors.uri,
        acct: federatedActors.acct,
        protocol: federatedActors.protocol,
      })
      .from(federatedActors)
      .where(
        and(
          where,
          eq(federatedActors.suspended, false),
          // An `instagram-graph` actor has no ActivityPub document to refresh;
          // its profile is Oxy's and its posts come from the Instagram connector.
          ne(federatedActors.protocol, 'instagram-graph'),
          options.skipAtproto ? ne(federatedActors.protocol, 'atproto') : undefined,
          taken.length > 0 ? notInArray(federatedActors.uri, taken) : undefined,
        ),
      )
      .orderBy(...order)
      .limit(limit - picked.length);
    picked.push(...rows);
  };

  if (followedUris.length > 0) {
    await take(and(inArray(federatedActors.uri, [...followedUris]), stale), [
      sql`${federatedActors.lastFetchedAt} asc nulls first`,
      asc(federatedActors.id),
    ]);
  }
  const followerUris = options.followerUris ?? [];
  const reachable = or(
    isNotNull(federatedActors.oxyUserId),
    followerUris.length > 0 ? inArray(federatedActors.uri, [...followerUris]) : undefined,
  );
  await take(and(reachable, isNull(federatedActors.lastFetchedAt)), []);
  await take(and(reachable, olderThanThreshold), [
    asc(federatedActors.lastFetchedAt),
    asc(federatedActors.id),
  ]);
  return picked;
}

/** The columns an outbox sync needs to fetch and attribute a remote actor's posts. */
export interface OutboxSyncActorRef {
  uri: string;
  acct: string;
  outboxUrl: string;
  oxyUserId?: string;
  /** The account's identity on its own network (`alice@x.com`), for a bridged actor. */
  networkAcct?: string;
}

/** Followed actors that advertise an outbox, for the periodic catch-up sync. */
export async function findActorsWithOutboxByUris(
  uris: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<OutboxSyncActorRef[]> {
  if (uris.length === 0) return [];
  const rows = await db
    .select({
      uri: federatedActors.uri,
      acct: federatedActors.acct,
      outboxUrl: federatedActors.outboxUrl,
      oxyUserId: federatedActors.oxyUserId,
      networkAcct: federatedActors.networkAcct,
    })
    .from(federatedActors)
    .where(and(inArray(federatedActors.uri, [...uris]), isNotNull(federatedActors.outboxUrl)));

  return rows.flatMap((row) =>
    row.outboxUrl === null
      ? []
      : [
          {
            uri: row.uri,
            acct: row.acct,
            outboxUrl: row.outboxUrl,
            oxyUserId: optional(row.oxyUserId),
            networkAcct: optional(row.networkAcct),
          },
        ],
  );
}

/** An actor the bounded historical backfill may advance, with its current progress. */
export interface OutboxBackfillCandidate extends OutboxSyncActorRef {
  id: string;
  profile?: { summary: string; type: string };
  outboxBackfill: FederatedOutboxBackfillState;
}

/**
 * Actors due a historical-backfill pass: resolved, advertising an outbox, not
 * finished, and not currently locked by another worker.
 *
 * Two total predicates carry the whole correctness of this query.
 *
 * `outbox_backfill_outbox_url IS DISTINCT FROM outbox_url` has to be `IS DISTINCT FROM` and not `<>`
 * because the left side is NULL for every actor that has never been backfilled —
 * the largest group this is meant to select — and `NULL <> 'https://…'` is NULL,
 * which `WHERE` discards. With `<>` the job would only ever pick up actors whose
 * remote had MOVED its outbox.
 *
 * `ORDER BY outbox_backfill_last_run_at ASC NULLS FIRST`: Postgres puts NULL
 * last by default. Without `NULLS FIRST` an actor that has never been
 * backfilled sorts behind every actor that has, so on any instance with more
 * resolved actors than one batch, the ones that most need a first pass never get
 * one.
 */
export async function findOutboxBackfillCandidates(
  now: Date,
  limit: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<OutboxBackfillCandidate[]> {
  const rows = await db
    .select()
    .from(federatedActors)
    .where(
      and(
        eq(federatedActors.suspended, false),
        isNotNull(federatedActors.outboxUrl),
        isNotNull(federatedActors.oxyUserId),
        or(
          isNull(federatedActors.outboxBackfillStatus),
          inArray(federatedActors.outboxBackfillStatus, ['pending', 'failed']),
          sql`${federatedActors.outboxBackfillOutboxUrl} is distinct from ${federatedActors.outboxUrl}`,
        ),
        or(
          isNull(federatedActors.outboxBackfillLockedUntil),
          lte(federatedActors.outboxBackfillLockedUntil, now),
        ),
      ),
    )
    .orderBy(
      sql`${federatedActors.outboxBackfillLastRunAt} asc nulls first`,
      asc(federatedActors.updatedAt),
      asc(federatedActors.id),
    )
    .limit(limit);

  return rows.flatMap((row) =>
    row.outboxUrl === null
      ? []
      : [
          {
            id: row.id,
            profile: row.summary
              ? { summary: row.summary.slice(0, 1000), type: row.type }
              : undefined,
            uri: row.uri,
            acct: row.acct,
            outboxUrl: row.outboxUrl,
            oxyUserId: optional(row.oxyUserId),
            outboxBackfill: assembleOutboxBackfill(row),
          },
        ],
  );
}

/** Followed actors looked up per statement by {@link findFollowedBackfillCandidates}. */
const FOLLOWED_LOOKUP_CHUNK = 500;

/**
 * The followed actors whose history walk is owed, for the share of each run kept
 * for them. The general walk ({@link findOutboxBackfillCandidates}) orders every
 * resolved actor, so a followed one would wait behind all that never ran.
 *
 * Owed: an unfinished walk (never run, `pending` or `failed`), and a `complete`
 * one that stopped short of `fullLimit` — an account on probation is copied in
 * part or not at all (`importAdmission.ts`) — when the follow is newer than its
 * end, or the walk a follow reopened is still under way (a saved cursor, or no
 * end recorded), or the actor moved its outbox. "Newer" allows `raceMarginMs`
 * for a walk that had decided how much to copy before the follow and finished
 * after it. `unavailable` is never owed.
 *
 * Waiting longest for its first run since the follow comes first (newest follow
 * first), then the rest, longest since their last run.
 *
 * Reads the follow edges, which are few, then those actors by their unique URI,
 * {@link FOLLOWED_LOOKUP_CHUNK} at a time: a short list under the URI as the only
 * predicate is read through `federated_actors_uri_key`, never by scanning the
 * table, so the rest is decided here.
 */
export async function findFollowedBackfillCandidates(
  now: Date,
  options: { fullLimit: number; raceMarginMs: number; limit: number },
  db: DatabaseOrTransaction = getDb(),
): Promise<OutboxBackfillCandidate[]> {
  const { fullLimit, raceMarginMs, limit } = options;
  const follows = await db
    .select({
      uri: federatedFollows.remoteActorUri,
      followedAt: max(federatedFollows.updatedAt),
    })
    .from(federatedFollows)
    .where(and(eq(federatedFollows.direction, 'outbound'), eq(federatedFollows.status, 'accepted')))
    .groupBy(federatedFollows.remoteActorUri);
  if (follows.length === 0) return [];
  const followedAt = new Map(follows.map((row) => [row.uri, row.followedAt?.getTime() ?? 0]));

  const uris = [...followedAt.keys()];
  const rows: ActorRow[] = [];
  for (let start = 0; start < uris.length; start += FOLLOWED_LOOKUP_CHUNK) {
    const chunk = uris.slice(start, start + FOLLOWED_LOOKUP_CHUNK);
    rows.push(
      ...(await db.select().from(federatedActors).where(inArray(federatedActors.uri, chunk))),
    );
  }

  const owed = rows.flatMap((row) => {
    const { outboxUrl } = row;
    const since = followedAt.get(row.uri) ?? 0;
    if (outboxUrl === null || row.oxyUserId === null) return [];
    if (row.outboxBackfillLockedUntil && row.outboxBackfillLockedUntil > now) return [];
    if (row.outboxBackfillStatus === 'unavailable') return [];
    if (row.outboxBackfillStatus === 'complete' && row.outboxBackfillOutboxUrl === outboxUrl) {
      if (row.outboxBackfillProcessedCount >= fullLimit) return [];
      const underWay =
        row.outboxBackfillCursorUrl !== null || row.outboxBackfillCompletedAt === null;
      const endedAt = row.outboxBackfillCompletedAt?.getTime() ?? 0;
      if (!underWay && since <= endedAt - raceMarginMs) return [];
    }
    const lastRun = row.outboxBackfillLastRunAt?.getTime() ?? 0;
    return [{ row, outboxUrl, since, lastRun, waiting: lastRun < since }];
  });
  owed.sort(
    (a, b) =>
      Number(b.waiting) - Number(a.waiting) ||
      (a.waiting ? b.since - a.since : a.lastRun - b.lastRun),
  );

  return owed.slice(0, limit).map(({ row, outboxUrl }) => ({
    id: row.id,
    uri: row.uri,
    acct: row.acct,
    outboxUrl,
    oxyUserId: optional(row.oxyUserId),
    outboxBackfill: assembleOutboxBackfill(row),
  }));
}

/**
 * "Some local account follows this actor": an accepted outbound follow edge.
 * Correlated on `qualified()` columns — a bare reference would bind to the
 * subquery's own table and silently match nothing (`schema/CONVENTIONS.md`).
 */
function followedLocallySql(): SQL {
  return sql`exists (
    select 1 from ${federatedFollows}
    where ${qualified(federatedFollows.remoteActorUri)} = ${qualified(federatedActors.uri)}
      and ${qualified(federatedFollows.direction)} = 'outbound'
      and ${qualified(federatedFollows.status)} = 'accepted'
  )`;
}

/** A Bluesky account the periodic sync should read the newest page of. */
export interface AtprotoSyncCandidate {
  id: string;
  uri: string;
}

/** A followed account that is due, with what the poll backoff asks about it. */
export interface AtprotoFollowedSyncCandidate extends AtprotoSyncCandidate {
  lastOutboxSyncAt: Date | null;
  /** Jetstream has been delivering this account since before its last read. */
  pushCovered: boolean;
}

/** The Jetstream followed set is re-read every minute (`jetstream/followedAccounts.ts`). */
const FOLLOWED_SET_MARGIN = sql`interval '2 minutes'`;

/**
 * An accepted `atproto` follow of this actor that is older than its last read:
 * the follow Jetstream tracks posts for, with a read after it began. Correlated
 * on `qualified()` columns, like {@link followedLocallySql}.
 */
function pushCoveredSql(): SQL {
  return sql`exists (
    select 1 from ${federatedFollows}
    where ${qualified(federatedFollows.remoteActorUri)} = ${qualified(federatedActors.uri)}
      and ${qualified(federatedFollows.direction)} = 'outbound'
      and ${qualified(federatedFollows.status)} = 'accepted'
      and ${qualified(federatedFollows.network)} = 'atproto'
      and ${qualified(federatedFollows.updatedAt)}
        < ${qualified(federatedActors.lastOutboxSyncAt)} - ${FOLLOWED_SET_MARGIN}
  )`;
}

/**
 * Followed atproto actors whose posts were last imported before `dueBefore`
 * (or never), the longest-waiting first.
 *
 * `last_outbox_sync_at` is the one "when did we last import this actor's posts"
 * stamp both protocols and both triggers write — a profile view stamps it too —
 * so an account someone just viewed is not fetched again by the periodic job.
 * `NULLS FIRST` because Postgres sorts NULL last: a never-synced account would
 * otherwise wait behind every synced one.
 *
 * `pushCoveredDueBefore` is the older bound an account Jetstream is delivering
 * waits for instead; a newly followed one still answers to `dueBefore`, and so
 * does one of `retryUris`, whose last read failed.
 */
export async function findAtprotoFollowedSyncCandidates(
  dueBefore: Date,
  limit: number,
  options: { pushCoveredDueBefore?: Date; retryUris?: readonly string[] } = {},
  db: DatabaseOrTransaction = getDb(),
): Promise<AtprotoFollowedSyncCandidate[]> {
  const { pushCoveredDueBefore, retryUris = [] } = options;
  return db
    .select({
      id: federatedActors.id,
      uri: federatedActors.uri,
      lastOutboxSyncAt: federatedActors.lastOutboxSyncAt,
      pushCovered: sql<boolean>`${pushCoveredSql()}`,
    })
    .from(federatedActors)
    .where(
      and(
        eq(federatedActors.protocol, 'atproto'),
        isNotNull(federatedActors.oxyUserId),
        eq(federatedActors.suspended, false),
        or(
          isNull(federatedActors.lastOutboxSyncAt),
          lt(federatedActors.lastOutboxSyncAt, dueBefore),
        ),
        followedLocallySql(),
        pushCoveredDueBefore
          ? or(
              isNull(federatedActors.lastOutboxSyncAt),
              lt(federatedActors.lastOutboxSyncAt, pushCoveredDueBefore),
              sql`not ${pushCoveredSql()}`,
              retryUris.length > 0 ? inArray(federatedActors.uri, [...retryUris]) : undefined,
            )
          : undefined,
      ),
    )
    .orderBy(sql`${federatedActors.lastOutboxSyncAt} asc nulls first`, asc(federatedActors.id))
    .limit(limit);
}

/**
 * A catch-up request is written into `last_outbox_sync_at` as the moment it was
 * made, this far in the past: due at once, unlike any other request, and told
 * apart from a read by falling before {@link CATCH_UP_CEILING}.
 */
const CATCH_UP_SHIFT_MS = 50 * 365 * 24 * 60 * 60 * 1000;
const CATCH_UP_CEILING = new Date('2000-01-01T00:00:00.000Z');

/** Whether a read stamp is a catch-up request rather than the time of a read. */
export function isAtprotoCatchUpStamp(stamp: Date | null | undefined): boolean {
  return stamp != null && stamp < CATCH_UP_CEILING;
}

/**
 * Put these Bluesky accounts back in the next periodic read: the live stream
 * named a post of theirs that could not be stored. The stamp becomes "long ago",
 * not "never", which a profile view reads as a first import still pending.
 */
export async function requestAtprotoCatchUp(
  uris: readonly string[],
  now: number = Date.now(),
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  if (uris.length === 0) return;
  await db
    .update(federatedActors)
    .set({ lastOutboxSyncAt: new Date(now - CATCH_UP_SHIFT_MS), updatedAt: new Date() })
    .where(
      and(
        inArray(federatedActors.uri, [...new Set(uris)]),
        eq(federatedActors.protocol, 'atproto'),
      ),
    );
}

/**
 * The Bluesky accounts followed through their Bridgy Fed actor: an accepted
 * ActivityPub follow of `https://bsky.brid.gy/ap/<did>` follows the account, and
 * {@link followedLocallySql}, which compares the stored URI, does not see it.
 */
async function findBridgeFollowedDids(db: DatabaseOrTransaction): Promise<string[]> {
  const rows = await db
    .selectDistinct({ uri: federatedFollows.remoteActorUri })
    .from(federatedFollows)
    .where(
      and(
        eq(federatedFollows.direction, 'outbound'),
        eq(federatedFollows.status, 'accepted'),
        like(federatedFollows.remoteActorUri, `${BRIDGY_BSKY_ACTOR_PREFIX}%`),
      ),
    );
  return rows.flatMap((row) => didFromBridgyActorUri(row.uri) ?? []);
}

/** A Bluesky account whose post history the bounded backfill may advance. */
export interface AtprotoHistoryCandidate extends AtprotoSyncCandidate {
  outboxBackfill: FederatedOutboxBackfillState;
}

/**
 * atproto actors whose post history is unfinished and unlocked: every followed
 * account (directly, or through its Bridgy Fed actor), and an account someone has opened (its posts were synced once) whose
 * whole history is at most `cheapPostsCount` posts — a page or two, so reading
 * all of it on discovery costs about what the profile view already did.
 *
 * Only atproto rows: the ActivityPub walk ({@link findOutboxBackfillCandidates})
 * requires an `outbox_url`, which an atproto actor never has, so the two never
 * pick each other's actors.
 *
 * ## Why separate arms
 *
 * Written as one `followed OR cheap` filter, no index can serve it: the planner
 * read every atproto row (~117k heap pages on production, 2026-11-28, 1.1 s and
 * 104k blocks a call) to keep a few thousand and sort them. Each half has an
 * index of its own — the followed accounts are the ~100 URIs local accounts
 * follow, reached through `federated_actors_uri_key`; the cheap ones are
 * `federated_actors_atproto_cheap_history_idx`, already in this order — so each
 * arm takes its own first `limit` ids, and the outer read orders their union
 * and cuts it to `limit` again, in the database, under its own collation.
 *
 * The result is the same set in the same order: `(last_run_at nulls first, id)`
 * is a total order (`id` is unique), and the first `limit` rows of a union are
 * among the first `limit` of one arm. An account in several arms is kept once.
 * The accounts followed through Bridgy Fed are a third arm, only when there are
 * any: a short list of URIs under the same unique index.
 */
export async function findAtprotoHistoryBackfillCandidates(
  now: Date,
  cheapPostsCount: number,
  limit: number,
  options: { followedOnly?: boolean } = {},
  db: DatabaseOrTransaction = getDb(),
): Promise<AtprotoHistoryCandidate[]> {
  const unlocked = or(
    isNull(federatedActors.outboxBackfillLockedUntil),
    lte(federatedActors.outboxBackfillLockedUntil, now),
  );
  const order = [
    sql`${federatedActors.outboxBackfillLastRunAt} asc nulls first`,
    asc(federatedActors.id),
  ];
  const followed = and(atprotoHistoryDueSql(federatedActors), unlocked, followedLocallySql());
  const bridgedDids = await findBridgeFollowedDids(db);
  const bridged =
    bridgedDids.length > 0
      ? and(
          atprotoHistoryDueSql(federatedActors),
          unlocked,
          inArray(federatedActors.uri, bridgedDids),
        )
      : undefined;
  /** The first `limit` ids of each arm, as one filter. */
  const firstOfEach = (arms: ReadonlyArray<SQL | undefined>): SQL => {
    const selects = arms.flatMap((arm) =>
      arm
        ? [
            sql`(${db
              .select({ id: federatedActors.id })
              .from(federatedActors)
              .where(arm)
              .orderBy(...order)
              .limit(limit)})`,
          ]
        : [],
    );
    return sql`${federatedActors.id} in (${sql.join(selects, sql` union `)})`;
  };
  // The cheap arm's bound is the index's literal; any other bound keeps the
  // single filter, which answers the same question without the index.
  const where = options.followedOnly
    ? bridged
      ? firstOfEach([followed, bridged])
      : followed
    : cheapPostsCount === ATPROTO_CHEAP_HISTORY_POSTS
      ? firstOfEach([and(atprotoCheapHistorySql(federatedActors), unlocked), followed, bridged])
      : and(
          atprotoHistoryDueSql(federatedActors),
          unlocked,
          or(
            followedLocallySql(),
            bridgedDids.length > 0 ? inArray(federatedActors.uri, bridgedDids) : undefined,
            and(
              isNotNull(federatedActors.lastOutboxSyncAt),
              gt(federatedActors.postsCount, 0),
              lte(federatedActors.postsCount, cheapPostsCount),
            ),
          ),
        );
  const rows = await db
    .select()
    .from(federatedActors)
    .where(where)
    .orderBy(...order)
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    uri: row.uri,
    outboxBackfill: assembleOutboxBackfill(row),
  }));
}

/**
 * A walk stopped at its probation (`connectors/atproto/accountSync.ts`), which is
 * the only thing that leaves a `complete` walk with a cursor saved, starts again
 * from the newest page. Not from the cursor: what the probation page refused
 * (junk, or a post past the cap, as beside a pinned one) is above it, and a post
 * already stored costs nothing to meet again.
 */
const RESTARTED_ATPROTO_WALK = {
  outboxBackfillStatus: 'pending',
  outboxBackfillCompletedAt: null,
  outboxBackfillCursorUrl: null,
  outboxBackfillPageCount: 0,
  outboxBackfillImportedCount: 0,
} as const;

/** The atproto walks {@link RESTARTED_ATPROTO_WALK} applies to. */
function cutAtprotoWalkSql(): SQL | undefined {
  return and(
    eq(federatedActors.protocol, 'atproto'),
    eq(federatedActors.outboxBackfillStatus, 'complete'),
    isNotNull(federatedActors.outboxBackfillCursorUrl),
  );
}

/**
 * Reopen the history walk of every followed Bluesky account it was cut short for,
 * however it is followed. The followed accounts are reached by their URIs, so
 * this costs one index read per follow.
 */
export async function resumeFollowedAtprotoHistories(
  db: DatabaseOrTransaction = getDb(),
): Promise<number> {
  const followed = db
    .select({ uri: federatedFollows.remoteActorUri })
    .from(federatedFollows)
    .where(
      and(
        eq(federatedFollows.direction, 'outbound'),
        eq(federatedFollows.status, 'accepted'),
        eq(federatedFollows.network, 'atproto'),
      ),
    );
  const bridgedDids = await findBridgeFollowedDids(db);
  let resumed = 0;
  // Two updates rather than one `OR`, so each reads its accounts by URI.
  for (const accounts of [
    inArray(federatedActors.uri, followed),
    bridgedDids.length > 0 ? inArray(federatedActors.uri, bridgedDids) : undefined,
  ]) {
    if (!accounts) continue;
    const rows = await db
      .update(federatedActors)
      .set(RESTARTED_ATPROTO_WALK)
      .where(and(accounts, cutAtprotoWalkSql()))
      .returning({ id: federatedActors.id });
    resumed += rows.length;
  }
  return resumed;
}

/**
 * Reopen one account's walk if it was cut short: for an account nobody follows,
 * once import admission no longer holds it to a probation.
 */
export async function reopenCutAtprotoHistory(
  actorId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(federatedActors)
    .set(RESTARTED_ATPROTO_WALK)
    .where(and(eq(federatedActors.id, actorId), cutAtprotoWalkSql()));
}

/**
 * The backfill-progress columns a caller may write.
 *
 * Named after the RECORD's field names rather than the columns' so the call sites
 * keep reading like the state machine they implement; the mapping to the flat
 * `outbox_backfill_*` columns happens once, below.
 */
export interface OutboxBackfillPatch {
  status?: FederatedOutboxBackfillState['status'] | null;
  outboxUrl?: string | null;
  cursorUrl?: string | null;
  cursorItemOffset?: number;
  processedCount?: number;
  importedCount?: number;
  existingCount?: number;
  pageCount?: number;
  lockedUntil?: Date | null;
  lastRunAt?: Date | null;
  completedAt?: Date | null;
  lastError?: string | null;
}

/**
 * Translate a patch into the flat columns.
 *
 * The return type is the table's own `Partial<$inferInsert>`, so a property that
 * does not name a real column fails `tsc` here — the one place a stale dot path
 * could otherwise become a write that silently does nothing.
 */
function toBackfillColumns(patch: OutboxBackfillPatch): Partial<ActorInsert> {
  const columns: Partial<ActorInsert> = {};
  if (patch.status !== undefined) columns.outboxBackfillStatus = patch.status;
  if (patch.outboxUrl !== undefined) columns.outboxBackfillOutboxUrl = patch.outboxUrl;
  if (patch.cursorUrl !== undefined) columns.outboxBackfillCursorUrl = patch.cursorUrl;
  if (patch.cursorItemOffset !== undefined) {
    columns.outboxBackfillCursorItemOffset = patch.cursorItemOffset;
  }
  if (patch.processedCount !== undefined)
    columns.outboxBackfillProcessedCount = patch.processedCount;
  if (patch.importedCount !== undefined) columns.outboxBackfillImportedCount = patch.importedCount;
  if (patch.existingCount !== undefined) columns.outboxBackfillExistingCount = patch.existingCount;
  if (patch.pageCount !== undefined) columns.outboxBackfillPageCount = patch.pageCount;
  if (patch.lockedUntil !== undefined) columns.outboxBackfillLockedUntil = patch.lockedUntil;
  if (patch.lastRunAt !== undefined) columns.outboxBackfillLastRunAt = patch.lastRunAt;
  if (patch.completedAt !== undefined) columns.outboxBackfillCompletedAt = patch.completedAt;
  if (patch.lastError !== undefined) columns.outboxBackfillLastError = patch.lastError;
  return columns;
}

/** Write backfill progress unconditionally. */
export async function updateOutboxBackfill(
  actorId: string,
  patch: OutboxBackfillPatch,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const columns = toBackfillColumns(patch);
  if (Object.keys(columns).length === 0) return;
  await db
    .update(federatedActors)
    .set({ ...columns, updatedAt: new Date() })
    .where(eq(federatedActors.id, actorId));
}

/**
 * Take the backfill lease on one actor, or report that someone else holds it.
 *
 * The lock predicate is re-tested INSIDE the update rather than trusted from the
 * candidate scan, so two workers that selected the same actor cannot both claim
 * it: the second one's `WHERE` no longer matches the row the first just locked.
 *
 * @returns whether this caller now holds the lease.
 */
export async function claimOutboxBackfill(
  actorId: string,
  now: Date,
  patch: OutboxBackfillPatch,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const claimed = await db
    .update(federatedActors)
    .set({ ...toBackfillColumns(patch), updatedAt: new Date() })
    .where(
      and(
        eq(federatedActors.id, actorId),
        or(
          isNull(federatedActors.outboxBackfillLockedUntil),
          lte(federatedActors.outboxBackfillLockedUntil, now),
        ),
      ),
    )
    .returning({ id: federatedActors.id });
  return claimed.length > 0;
}
