/**
 * EndorsementSignalService — keeps Oxy's cross-app endorsement graph in sync
 * with Mention's curation membership (starter packs + account lists).
 *
 * Model: an owner who puts members into a starter pack or a PUBLIC account list
 * is ENDORSING those members. A private list and a pack mirrored from another
 * network endorse nobody. Mention reports this as desired-state edges
 * (`ownerId` endorses each `memberId`, scoped by the pack/list `_id`). Oxy owns
 * all reputation weighting — Mention sends the raw membership only.
 *
 * Desired-state + idempotent + self-healing:
 *  - {@link syncScope} recomputes the CURRENT member set for one pack/list and
 *    pushes it as `add` edges for that scope.
 *  - {@link syncScopeMembershipChange} captures members removed by an update
 *    before the update drops them, persists those pending retractions in the
 *    outbox, and then re-syncs the scope.
 *  - When the scope is deleted, the deletion path captures the final member set
 *    and passes it explicitly to {@link syncScopeRemoval}.
 *
 * Reliability: every sync writes/refreshes an `endorsement_outbox` row
 * FIRST, then attempts an immediate push. Success marks the row `sent`; failure
 * leaves it `pending` with backoff for the drain job ({@link flushOutbox}).
 */

import { asc, eq } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import {
  accountListMembers,
  accountLists,
  starterPackMembers,
  starterPacks,
} from '../../db/schema/lists';
import {
  armEndorsementScope,
  clearEndorsementScope,
  findDueEndorsementScopes,
  loadPendingRemoval,
  markEndorsementFailed,
  markEndorsementSent,
  readEndorsementStatus,
  type EndorsementSource,
} from '../../db/outbox/endorsementOutboxRepository';
import { oxySignalsClient, type OxySignalsClient, type EndorsementEdge } from './OxySignalsClient';
import { logger } from '../../utils/logger';

/** Max outbox rows drained per flush page. */
const FLUSH_PAGE_SIZE = 200;

/** Resolved desired state for a single scope. */
interface ScopeState {
  ownerId: string;
  memberIds: string[];
}

export class EndorsementSignalService {
  constructor(private readonly signalsClient: OxySignalsClient = oxySignalsClient) {}

  /**
   * Load the owner + current members for a scope. Returns null when the source
   * document no longer exists (deleted) — the caller then handles retraction.
   */
  private async loadScopeState(
    source: EndorsementSource,
    sourceId: string,
  ): Promise<ScopeState | null> {
    if (source === 'starterPack') {
      // Postgres, matching the account-list branch below: every writer,
      // including the atproto mirror, writes `starter_packs`. A `null` here
      // does not mean "unknown", it means DELETED, so the caller retracts the
      // endorsements; a stale read would therefore withdraw signal for live
      // packs rather than merely go stale.
      const [pack] = await getDb()
        .select({
          ownerOxyUserId: starterPacks.ownerOxyUserId,
          sourceNetwork: starterPacks.sourceNetwork,
        })
        .from(starterPacks)
        .where(eq(starterPacks.id, sourceId))
        .limit(1);
      if (!pack) return null;
      // A pack mirrored from another network is a stranger's curation, not an
      // endorsement by this owner: the owner is a federated account that never
      // chose to vouch inside Oxy. It exists, so it is NOT `null` (deleted, which
      // retracts); it simply endorses nobody.
      if (pack.sourceNetwork !== null) {
        return { ownerId: pack.ownerOxyUserId, memberIds: [] };
      }
      const packMembers = await getDb()
        .select({ oxyUserId: starterPackMembers.oxyUserId })
        .from(starterPackMembers)
        .where(eq(starterPackMembers.packId, sourceId))
        .orderBy(asc(starterPackMembers.position));
      return {
        ownerId: pack.ownerOxyUserId,
        memberIds: packMembers.map((member) => member.oxyUserId),
      };
    }
    // Postgres, where every list is written. `null` here does not mean
    // "unknown", it means "deleted", so the caller RETRACTS the endorsements
    // instead of leaving them alone. A stale read would therefore not merely go
    // stale: it would actively withdraw signal for lists that are alive.
    //
    // Members come from the child table, ordered by `position` so the edge set
    // is built in the list's own order rather than an arbitrary one.
    const [list] = await getDb()
      .select({ ownerOxyUserId: accountLists.ownerOxyUserId, isPublic: accountLists.isPublic })
      .from(accountLists)
      .where(eq(accountLists.id, sourceId))
      .limit(1);
    if (!list) return null;
    // A private list is the owner's own bookkeeping, not a public vouch: the
    // members never agreed to be endorsed by it and nobody can see it. It exists
    // (not `null`, which retracts), and endorses nobody.
    if (!list.isPublic) {
      return { ownerId: list.ownerOxyUserId, memberIds: [] };
    }
    const members = await getDb()
      .select({ oxyUserId: accountListMembers.oxyUserId })
      .from(accountListMembers)
      .where(eq(accountListMembers.listId, sourceId))
      .orderBy(asc(accountListMembers.position));
    return { ownerId: list.ownerOxyUserId, memberIds: members.map((m) => m.oxyUserId) };
  }

  /**
   * Build the desired-state `add` edges for a scope: owner endorses each unique
   * member (excluding self-endorsement). Empty when there are no members.
   */
  private buildAddEdges(state: ScopeState, sourceId: string): EndorsementEdge[] {
    const unique = new Set(state.memberIds.filter((id) => id && id !== state.ownerId));
    return Array.from(unique).map((memberId) => ({
      ownerId: state.ownerId,
      memberId,
      op: 'add' as const,
      sourceId,
    }));
  }

  /** Build `remove` edges for captured, no-longer-current members. */
  private buildRemoveEdges(
    ownerId: string | undefined,
    memberIds: string[] | undefined,
    sourceId: string,
  ): EndorsementEdge[] {
    if (!ownerId) return [];
    const unique = new Set((memberIds ?? []).filter((id) => id && id !== ownerId));
    return Array.from(unique).map((memberId) => ({
      ownerId,
      memberId,
      op: 'remove' as const,
      sourceId,
    }));
  }

  /**
   * Upsert/re-arm the outbox row for a scope so it is `pending` and due now.
   * Returns the row's current attempt count (0 for a fresh row).
   */
  private async armOutbox(
    source: EndorsementSource,
    sourceId: string,
    removal?: { ownerId: string; memberIds: string[] },
  ): Promise<void> {
    await armEndorsementScope(source, sourceId, removal);
  }

  /** Mark a scope's outbox row as successfully sent. */
  private async markSent(source: EndorsementSource, sourceId: string): Promise<void> {
    await markEndorsementSent(source, sourceId);
  }

  /** Record a failed attempt with backoff, leaving the row pending. */
  private async markFailed(
    source: EndorsementSource,
    sourceId: string,
    error: unknown,
  ): Promise<void> {
    // The increment and the backoff it feeds are the repository's, in one
    // transaction: reading `attempts` here and writing the sum back let two
    // overlapping drains compute the same successor, which stopped the backoff
    // growing for exactly the scopes that keep failing.
    await markEndorsementFailed(
      source,
      sourceId,
      error instanceof Error ? error.message : String(error),
    );
  }

  /**
   * Re-sync the desired endorsement state for one scope. Persists/arms the
   * outbox row first, then attempts an immediate push of the current member set.
   * Idempotent: re-running over an unchanged scope re-pushes the same edges
   * (Oxy treats re-adds as no-ops). When the scope no longer exists, the push is
   * empty and the row is marked sent (members are retracted via
   * {@link syncScopeRemoval} at the deletion call site, which has the member ids).
   */
  async syncScope(source: EndorsementSource, sourceId: string): Promise<void> {
    await this.armOutbox(source, sourceId);

    try {
      const [state, pending] = await Promise.all([
        this.loadScopeState(source, sourceId),
        loadPendingRemoval(source, sourceId),
      ]);
      const edges = [
        ...this.buildRemoveEdges(pending.ownerId, pending.memberIds, sourceId),
        ...(state ? this.buildAddEdges(state, sourceId) : []),
      ];
      await this.signalsClient.pushEndorsements(edges);
      await this.markSent(source, sourceId);
    } catch (error) {
      logger.warn('[EndorsementSignal] sync failed; left pending', {
        type: source,
        error,
      });
      await this.markFailed(source, sourceId, error);
    }
  }

  /**
   * Re-sync a scope after a membership replacement/removal. The caller passes
   * the pre-save and post-save member lists so members that disappeared can be
   * emitted as durable `remove` edges even though they are no longer in the database.
   */
  async syncScopeMembershipChange(
    source: EndorsementSource,
    sourceId: string,
    ownerId: string,
    previousMemberIds: string[],
    nextMemberIds: string[],
  ): Promise<void> {
    const next = new Set(nextMemberIds);
    const removed = Array.from(new Set(previousMemberIds.filter((id) => id && !next.has(id))));
    await this.armOutbox(source, sourceId, { ownerId, memberIds: removed });

    try {
      const [state, pending] = await Promise.all([
        this.loadScopeState(source, sourceId),
        loadPendingRemoval(source, sourceId),
      ]);
      const edges = [
        ...this.buildRemoveEdges(
          pending.ownerId ?? ownerId,
          pending.memberIds ?? removed,
          sourceId,
        ),
        ...(state ? this.buildAddEdges(state, sourceId) : []),
      ];
      await this.signalsClient.pushEndorsements(edges);
      await this.markSent(source, sourceId);
    } catch (error) {
      logger.warn('[EndorsementSignal] membership sync failed; left pending', {
        type: source,
        error,
      });
      await this.markFailed(source, sourceId, error);
    }
  }

  /**
   * Retract endorsements for a scope being deleted. The deletion call site holds
   * the final member set (the source document is gone by drain time), so it is
   * passed explicitly. Pushes `remove` edges for `ownerId`→each member, then
   * clears the outbox row for the scope.
   */
  async syncScopeRemoval(
    source: EndorsementSource,
    sourceId: string,
    ownerId: string,
    memberIds: string[],
  ): Promise<void> {
    const unique = new Set(memberIds.filter((id) => id && id !== ownerId));
    const edges: EndorsementEdge[] = Array.from(unique).map((memberId) => ({
      ownerId,
      memberId,
      op: 'remove' as const,
      sourceId,
    }));

    // The source document is already deleted, so a desired-state re-sync (which
    // recomputes from the now-missing scope) cannot reconstruct the `remove`
    // edges. Retraction is therefore a best-effort push at deletion time; the
    // outbox row is cleared regardless so a stale `pending` row is never left
    // behind for a scope that no longer exists.
    try {
      await this.signalsClient.pushEndorsements(edges);
    } catch (error) {
      logger.warn('[EndorsementSignal] removal push failed', {
        type: source,
        error,
      });
    } finally {
      await clearEndorsementScope(source, sourceId).catch((err) => {
        logger.warn('[EndorsementSignal] failed to clear outbox row', {
          type: source,
          error: err,
        });
      });
    }
  }

  /**
   * Drain pending outbox rows whose backoff has elapsed. Re-runs {@link syncScope}
   * for each (recomputing the current member set), so a row deleted between
   * enqueue and drain becomes a no-op push that marks the row sent. Bounded per
   * call; the periodic job re-invokes until the backlog clears.
   */
  async flushOutbox(): Promise<{ processed: number; sent: number; failed: number }> {
    const rows = await findDueEndorsementScopes(FLUSH_PAGE_SIZE);

    let sent = 0;
    let failed = 0;
    for (const row of rows) {
      await this.syncScope(row.source, row.sourceId);
      const after = await readEndorsementStatus(row.source, row.sourceId);
      if (after === 'sent') sent += 1;
      else failed += 1;
    }

    if (rows.length > 0) {
      logger.info(
        `[EndorsementSignal] flushed ${rows.length} outbox rows: sent=${sent} failed=${failed}`,
      );
    }
    return { processed: rows.length, sent, failed };
  }
}

export const endorsementSignalService = new EndorsementSignalService();
export default endorsementSignalService;
