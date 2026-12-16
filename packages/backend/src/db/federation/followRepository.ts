/**
 * `federated_follows` — every follow edge that crosses a protocol boundary.
 *
 * One table, so there is no assembly to hide; what this module exists for is the
 * `UNIQUE (local_user_id, remote_actor_uri, direction)` constraint, which is the
 * only thing that makes an inbound Follow idempotent under redelivery, and the
 * handful of predicates that are easy to translate WRONG.
 *
 * ## `updateOne` is not `UPDATE`
 *
 * A follow transition must write AT MOST ONE row; a bare SQL `UPDATE` writes
 * every matching row. Three of the follow transitions are matched by
 * `(remote_actor_uri, direction, status)` WITHOUT a local user — an `Accept` that
 * arrives with no resolvable Follow id has to guess which pending row it answers
 * — so on any instance where two local users follow the same remote actor, the
 * bare `UPDATE` accepts BOTH from one Accept. Each of those three goes
 * through {@link oneRowMatching}, which pins the update to a single id chosen by
 * the same predicate.
 *
 * Which row is chosen is arbitrary; "exactly one" is the point — widening it
 * would mean a remote server could accept a follow it was never asked about.
 */

import { and, asc, eq, gt, inArray, or, sql, type SQL } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import { federatedActors, federatedFollows } from '../schema/federation';

type FollowRow = typeof federatedFollows.$inferSelect;

/** `outbound` (we follow them) | `inbound` (they follow us). */
export type FollowDirection = FollowRow['direction'];
/** `pending` | `accepted` | `rejected`. */
export type FollowStatus = FollowRow['status'];
/** `activitypub` | `atproto`. */
export type FollowNetwork = FollowRow['network'];

/** One follow edge, as consumers read it. */
export interface FederatedFollowRecord {
  id: string;
  localUserId: string;
  remoteActorUri: string;
  direction: FollowDirection;
  status: FollowStatus;
  network: FollowNetwork;
  /** The Follow activity URI we published. Remote servers hold this value. */
  activityId?: string;
  createdAt: Date;
  updatedAt: Date;
}

function assemble(row: FollowRow): FederatedFollowRecord {
  return {
    id: row.id,
    localUserId: row.localUserId,
    remoteActorUri: row.remoteActorUri,
    direction: row.direction,
    status: row.status,
    network: row.network,
    activityId: row.activityId ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * A predicate narrowed to ONE row — the `updateOne` / `deleteOne` semantics.
 *
 * The inner select is built by drizzle rather than written as a raw `sql`
 * template, which is what keeps its column references qualified: a hand-written
 * subquery that names its own `FROM` renders an interpolated column BARE, so an
 * outer-table reference silently resolves against the subquery's table instead.
 * Here both sides are the same table, so the bug would not merely return the
 * wrong row — it would return one that matched nothing the caller asked for.
 */
function oneRowMatching(where: SQL | undefined): SQL {
  const target = getDb()
    .select({ id: federatedFollows.id })
    .from(federatedFollows)
    .where(where)
    .orderBy(asc(federatedFollows.id))
    .limit(1);
  return inArray(federatedFollows.id, target);
}

/** What a follow-edge listing narrows to. Every field is optional and ANDed. */
export interface FollowFilter {
  localUserId?: string;
  /**
   * SEVERAL local accounts at once — the cross-account thread audience, which
   * asks about every participant in one statement rather than one read each.
   * Empty means "no account can match", exactly like {@link FollowFilter.statuses}.
   */
  localUserIds?: readonly string[];
  remoteActorUri?: string;
  /** SEVERAL remote actors at once; empty means "no actor can match". */
  remoteActorUris?: readonly string[];
  direction?: FollowDirection;
  statuses?: readonly FollowStatus[];
  /** The protocol the edge was made over (`atproto` for a Bluesky follow). */
  network?: FollowNetwork;
}

function followClauses(filter: FollowFilter): SQL[] | null {
  const clauses: SQL[] = [];
  if (filter.localUserId !== undefined)
    clauses.push(eq(federatedFollows.localUserId, filter.localUserId));
  if (filter.localUserIds !== undefined) {
    if (filter.localUserIds.length === 0) return null;
    clauses.push(inArray(federatedFollows.localUserId, [...filter.localUserIds]));
  }
  if (filter.remoteActorUri !== undefined) {
    clauses.push(eq(federatedFollows.remoteActorUri, filter.remoteActorUri));
  }
  if (filter.remoteActorUris !== undefined) {
    if (filter.remoteActorUris.length === 0) return null;
    clauses.push(inArray(federatedFollows.remoteActorUri, [...filter.remoteActorUris]));
  }
  if (filter.direction !== undefined)
    clauses.push(eq(federatedFollows.direction, filter.direction));
  if (filter.network !== undefined) clauses.push(eq(federatedFollows.network, filter.network));
  if (filter.statuses !== undefined) {
    // An empty status list means "no status can match", not "any status" — the
    // opposite of what dropping the clause would mean. `null` says so to the
    // caller, which returns early rather than running an unfiltered query.
    if (filter.statuses.length === 0) return null;
    clauses.push(inArray(federatedFollows.status, [...filter.statuses]));
  }
  return clauses;
}

/**
 * Whether ANY row matches — the "is this actor followed by someone here?" gate
 * and the "does the viewer follow this actor?" one.
 *
 * `LIMIT 1` on a projection of the id: both callers want a boolean, and one of
 * them asks it about a viewer who may follow thousands of remote actors.
 */
export async function existsFollow(
  filter: FollowFilter,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const clauses = followClauses(filter);
  if (clauses === null) return false;

  const rows = await db
    .select({ id: federatedFollows.id })
    .from(federatedFollows)
    .where(clauses.length > 0 ? and(...clauses) : undefined)
    .limit(1);
  return rows.length > 0;
}

/**
 * How many edges match a filter.
 *
 * Separate from {@link findFollows} because the purge counts a domain's accepted
 * outbound follows BEFORE deleting them — that number is what the automatic
 * path's circuit breaker refuses on, so pulling every row across the wire to
 * take its length would make a safety measurement pay for rows nobody reads.
 */
export async function countFollows(
  filter: FollowFilter,
  db: DatabaseOrTransaction = getDb(),
): Promise<number> {
  const clauses = followClauses(filter);
  if (clauses === null) return 0;
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(federatedFollows)
    .where(clauses.length > 0 ? and(...clauses) : undefined);
  return row?.count ?? 0;
}

/** Every follow edge matching a filter. */
export async function findFollows(
  filter: FollowFilter,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedFollowRecord[]> {
  const clauses = followClauses(filter);
  if (clauses === null) return [];
  const rows = await db
    .select()
    .from(federatedFollows)
    .where(clauses.length > 0 ? and(...clauses) : undefined);
  return rows.map(assemble);
}

// Follow and actor URIs are unique on their respective sides of this join.
// Retain the URI for the mutual intersection, without fetching actor profiles.
export async function acceptedOutboundAuthors(
  localUserId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<ReadonlyMap<string, string>> {
  const rows = await db
    .select({ uri: federatedFollows.remoteActorUri, id: federatedActors.oxyUserId })
    .from(federatedFollows)
    .innerJoin(federatedActors, eq(federatedActors.uri, federatedFollows.remoteActorUri))
    .where(
      and(
        eq(federatedFollows.localUserId, localUserId),
        eq(federatedFollows.direction, 'outbound'),
        eq(federatedFollows.status, 'accepted'),
      ),
    );
  const authors = new Map<string, string>();
  for (const { uri, id } of rows) if (id) authors.set(uri, id);
  return authors;
}

/**
 * The DISTINCT remote actor URIs matching a filter — the follow-graph reads.
 *
 * `selectDistinct` rather than a `Set` built in TypeScript: these callers union
 * the result into a feed's `followingIds`, and pulling every duplicate row across
 * the wire to discard it is the difference between one round trip and one per
 * follower on a well-connected account.
 */
export async function distinctRemoteActorUris(
  filter: FollowFilter,
  db: DatabaseOrTransaction = getDb(),
): Promise<string[]> {
  const clauses = followClauses(filter);
  if (clauses === null) return [];

  const rows = await db
    .selectDistinct({ remoteActorUri: federatedFollows.remoteActorUri })
    .from(federatedFollows)
    .where(clauses.length > 0 ? and(...clauses) : undefined);
  return rows.map((row) => row.remoteActorUri);
}

/**
 * The edges an `Update(Person)` fan-out reaches: accepted ActivityPub follows of
 * a local account by a remote actor. The same direction and status as the
 * delivery service's follower read (`listAcceptedInboundFollowerActorUris`),
 * narrowed to ActivityPub because only an ActivityPub follower has an inbox.
 */
export const REMOTE_FOLLOWER_EDGE: FollowFilter = {
  direction: 'inbound',
  statuses: ['accepted'],
  network: 'activitypub',
};

/**
 * One page of the local accounts with at least one remote ActivityPub follower,
 * in `local_user_id` order after `after` (keyset paging; `''` starts). Served by
 * `federated_follows_local_direction_status_idx`.
 */
export async function pageLocalUsersWithRemoteFollowers(
  after: string,
  limit: number,
  db: DatabaseOrTransaction = getDb(),
  edge: FollowFilter = REMOTE_FOLLOWER_EDGE,
): Promise<string[]> {
  // `null` means no row can match (an empty status list): answer that, never run unfiltered.
  const clauses = followClauses(edge);
  if (!clauses) return [];
  const rows = await db
    .selectDistinct({ localUserId: federatedFollows.localUserId })
    .from(federatedFollows)
    .where(and(gt(federatedFollows.localUserId, after), ...clauses))
    .orderBy(asc(federatedFollows.localUserId))
    .limit(limit);
  return rows.map((row) => row.localUserId);
}

/**
 * A local account's accepted remote ActivityPub followers, counted per server
 * host (lowercased). Read-only; used to verify a handle change kept every follow.
 */
export async function remoteFollowerHostCounts(
  localUserId: string,
  db: DatabaseOrTransaction = getDb(),
  edge: FollowFilter = REMOTE_FOLLOWER_EDGE,
): Promise<Record<string, number>> {
  // `null` means no row can match (an empty status list): answer that, never run unfiltered.
  const clauses = followClauses({ ...edge, localUserId });
  if (!clauses) return {};
  const rows = await db
    .select({ remoteActorUri: federatedFollows.remoteActorUri })
    .from(federatedFollows)
    .where(and(...clauses));
  const counts: Record<string, number> = {};
  for (const { remoteActorUri } of rows) {
    let host = 'unparseable';
    try {
      host = new URL(remoteActorUri).hostname.toLowerCase();
    } catch {
      // Counted under one bucket rather than dropped, so the total stays exact.
    }
    counts[host] = (counts[host] ?? 0) + 1;
  }
  return counts;
}

/** Whether a local account has at least one remote ActivityPub follower. */
export async function hasRemoteFollowers(
  localUserId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  return existsFollow({ ...REMOTE_FOLLOWER_EDGE, localUserId }, db);
}

/** One edge identified by the unique triple, or `null`. */
export async function findFollow(
  localUserId: string,
  remoteActorUri: string,
  direction: FollowDirection,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedFollowRecord | null> {
  const [row] = await db
    .select()
    .from(federatedFollows)
    .where(
      and(
        eq(federatedFollows.localUserId, localUserId),
        eq(federatedFollows.remoteActorUri, remoteActorUri),
        eq(federatedFollows.direction, direction),
      ),
    )
    .limit(1);
  return row ? assemble(row) : null;
}

/**
 * The inbound edge for a remote actor, optionally scoped to one local user.
 *
 * An `Undo(Follow)` may or may not name the local target, so the engine asks for
 * "the inbound follow from this actor" and takes whichever row answers when it
 * cannot narrow further.
 */
export async function findInboundFollow(
  remoteActorUri: string,
  localUserId: string | undefined,
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedFollowRecord | null> {
  const clauses: SQL[] = [
    eq(federatedFollows.remoteActorUri, remoteActorUri),
    eq(federatedFollows.direction, 'inbound'),
  ];
  if (localUserId !== undefined) clauses.push(eq(federatedFollows.localUserId, localUserId));

  const [row] = await db
    .select()
    .from(federatedFollows)
    .where(and(...clauses))
    .orderBy(asc(federatedFollows.id))
    .limit(1);
  return row ? assemble(row) : null;
}

/**
 * Record an accepted INBOUND follow.
 *
 * `ON CONFLICT` on the unique triple is what makes a redelivered Follow a no-op
 * instead of a duplicate follower: ActivityPub servers retry deliveries freely,
 * and the AP-side row is what the sharing-off cleanup later enumerates to unwind
 * the Oxy edges.
 */
export async function upsertInboundAccepted(
  localUserId: string,
  remoteActorUri: string,
  activityId: string | undefined,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .insert(federatedFollows)
    .values({
      localUserId,
      remoteActorUri,
      direction: 'inbound',
      status: 'accepted',
      activityId: activityId ?? null,
    })
    .onConflictDoUpdate({
      target: [
        federatedFollows.localUserId,
        federatedFollows.remoteActorUri,
        federatedFollows.direction,
      ],
      set: { status: 'accepted', activityId: activityId ?? null, updatedAt: new Date() },
    });
}

/**
 * Record a Bluesky account's follow of a local user (network `atproto`), under
 * the follow record's AT-URI. True when it is new: no row yet, or one written
 * for another follow record. A redelivered record writes nothing and is false,
 * so the caller notifies once per follow.
 */
export async function upsertInboundAtprotoFollow(
  localUserId: string,
  did: string,
  recordUri: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const written = await db
    .insert(federatedFollows)
    .values({
      localUserId,
      remoteActorUri: did,
      direction: 'inbound',
      status: 'accepted',
      network: 'atproto',
      activityId: recordUri,
    })
    .onConflictDoUpdate({
      target: [
        federatedFollows.localUserId,
        federatedFollows.remoteActorUri,
        federatedFollows.direction,
      ],
      set: { status: 'accepted', network: 'atproto', activityId: recordUri, updatedAt: new Date() },
      setWhere: sql`${federatedFollows.activityId} is distinct from ${recordUri} or ${federatedFollows.status} <> 'accepted'`,
    })
    .returning({ id: federatedFollows.id });
  return written.length > 0;
}

/**
 * The inbound Bluesky follows a follow record stands for: the account's inbound
 * edges stored under that record's AT-URI (`federated_follows_remote_direction_idx`).
 */
export async function findInboundAtprotoFollowsByRecord(
  did: string,
  recordUri: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<Array<{ id: string; localUserId: string }>> {
  return db
    .select({ id: federatedFollows.id, localUserId: federatedFollows.localUserId })
    .from(federatedFollows)
    .where(
      and(
        eq(federatedFollows.remoteActorUri, did),
        eq(federatedFollows.direction, 'inbound'),
        eq(federatedFollows.activityId, recordUri),
      ),
    );
}

/** Record (or re-record) a pending OUTBOUND follow we just sent. */
export async function upsertOutboundPending(
  localUserId: string,
  remoteActorUri: string,
  activityId: string | undefined,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .insert(federatedFollows)
    .values({
      localUserId,
      remoteActorUri,
      direction: 'outbound',
      status: 'pending',
      activityId: activityId ?? null,
    })
    .onConflictDoUpdate({
      target: [
        federatedFollows.localUserId,
        federatedFollows.remoteActorUri,
        federatedFollows.direction,
      ],
      set: { status: 'pending', activityId: activityId ?? null, updatedAt: new Date() },
    });
}

/**
 * Record an atproto subscription.
 *
 * There is no wire Follow for atproto — the edge is a local subscription that
 * makes the actor's posts backfill — so it is written straight to `accepted`.
 */
export async function upsertOutboundAcceptedSubscription(
  localUserId: string,
  remoteActorUri: string,
  network: FollowNetwork,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .insert(federatedFollows)
    .values({
      localUserId,
      remoteActorUri,
      direction: 'outbound',
      status: 'accepted',
      network,
    })
    .onConflictDoUpdate({
      target: [
        federatedFollows.localUserId,
        federatedFollows.remoteActorUri,
        federatedFollows.direction,
      ],
      set: { status: 'accepted', network, updatedAt: new Date() },
    });
}

/**
 * Accept the pending outbound follow this Accept names by activity id.
 *
 * @returns whether a row was accepted, so the engine can fall back to
 *   {@link markOutboundAcceptedAnyPending} when the Accept carried a string ref
 *   whose id matches nothing.
 */
export async function markOutboundAcceptedByActivityId(
  remoteActorUri: string,
  activityId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const updated = await db
    .update(federatedFollows)
    .set({ status: 'accepted', updatedAt: new Date() })
    .where(
      oneRowMatching(
        and(
          eq(federatedFollows.remoteActorUri, remoteActorUri),
          eq(federatedFollows.direction, 'outbound'),
          eq(federatedFollows.status, 'pending'),
          eq(federatedFollows.activityId, activityId),
        ),
      ),
    )
    .returning({ id: federatedFollows.id });
  return updated.length > 0;
}

/** Accept ANY pending outbound follow to this actor — the id-less Accept fallback. */
export async function markOutboundAcceptedAnyPending(
  remoteActorUri: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const updated = await db
    .update(federatedFollows)
    .set({ status: 'accepted', updatedAt: new Date() })
    .where(
      oneRowMatching(
        and(
          eq(federatedFollows.remoteActorUri, remoteActorUri),
          eq(federatedFollows.direction, 'outbound'),
          eq(federatedFollows.status, 'pending'),
        ),
      ),
    )
    .returning({ id: federatedFollows.id });
  return updated.length > 0;
}

/** Reject a pending outbound follow, narrowed by activity id when the Reject names one. */
export async function markOutboundRejected(
  remoteActorUri: string,
  activityId: string | undefined,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const clauses: SQL[] = [
    eq(federatedFollows.remoteActorUri, remoteActorUri),
    eq(federatedFollows.direction, 'outbound'),
    eq(federatedFollows.status, 'pending'),
  ];
  if (activityId !== undefined) clauses.push(eq(federatedFollows.activityId, activityId));

  await db
    .update(federatedFollows)
    .set({ status: 'rejected', updatedAt: new Date() })
    .where(oneRowMatching(and(...clauses)));
}

/**
 * A local account's outbound follows that are of one Oxy follow target: recorded
 * under one of `actorUris`, or under a stored actor linked to one of
 * `oxyUserIds` (`services/federation/followSync/`).
 */
export async function findOutboundFollowsOfTarget(
  localUserId: string,
  target: { actorUris: readonly string[]; oxyUserIds: readonly string[] },
  db: DatabaseOrTransaction = getDb(),
): Promise<FederatedFollowRecord[]> {
  const matches: SQL[] = [];
  if (target.actorUris.length > 0) {
    matches.push(inArray(federatedFollows.remoteActorUri, [...target.actorUris]));
  }
  if (target.oxyUserIds.length > 0) {
    matches.push(
      inArray(
        federatedFollows.remoteActorUri,
        db
          .select({ uri: federatedActors.uri })
          .from(federatedActors)
          .where(inArray(federatedActors.oxyUserId, [...target.oxyUserIds])),
      ),
    );
  }
  // Nothing to match is no row, never an unfiltered read.
  if (matches.length === 0) return [];
  const rows = await db
    .select()
    .from(federatedFollows)
    .where(
      and(
        eq(federatedFollows.localUserId, localUserId),
        eq(federatedFollows.direction, 'outbound'),
        or(...matches),
      ),
    )
    .orderBy(asc(federatedFollows.id));
  return rows.map(assemble);
}

/** Remove one edge by id. */
export async function deleteFollowById(
  id: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db.delete(federatedFollows).where(eq(federatedFollows.id, id));
}

/**
 * Remove several edges by id.
 *
 * Id-scoped on purpose: the sharing-off cleanup reads the rows it intends to
 * unwind, bridges each one, and only then deletes. A predicate-scoped delete
 * would also sweep up a fresh inbound Follow that arrived between the read and
 * the delete — a follower silently lost to a race with the toggle.
 */
export async function deleteFollowsByIds(
  ids: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<number> {
  if (ids.length === 0) return 0;
  const deleted = await db
    .delete(federatedFollows)
    .where(inArray(federatedFollows.id, [...ids]))
    .returning({ id: federatedFollows.id });
  return deleted.length;
}

/** Remove the edge identified by the unique triple, if it exists. */
export async function deleteFollow(
  localUserId: string,
  remoteActorUri: string,
  direction: FollowDirection,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .delete(federatedFollows)
    .where(
      and(
        eq(federatedFollows.localUserId, localUserId),
        eq(federatedFollows.remoteActorUri, remoteActorUri),
        eq(federatedFollows.direction, direction),
      ),
    );
}

/** Remove every edge naming a local user or a remote actor — the purge scripts. */
export async function deleteFollowsFor(
  filter: { localUserId?: string; remoteActorUri?: string },
  db: DatabaseOrTransaction = getDb(),
): Promise<number> {
  const clauses: SQL[] = [];
  if (filter.localUserId !== undefined)
    clauses.push(eq(federatedFollows.localUserId, filter.localUserId));
  if (filter.remoteActorUri !== undefined) {
    clauses.push(eq(federatedFollows.remoteActorUri, filter.remoteActorUri));
  }
  if (clauses.length === 0) return 0;

  const deleted = await db
    .delete(federatedFollows)
    .where(or(...clauses))
    .returning({ id: federatedFollows.id });
  return deleted.length;
}
