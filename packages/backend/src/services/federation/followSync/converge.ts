/**
 * Converge Mention's transport follows (`federated_follows`) to Oxy's follow
 * graph, one follower/target pair at a time (Oxy ADR 0069).
 *
 * Oxy owns the follow edge; Mention owns the remote half. A change in the feed
 * only NAMES a pair: what is done comes from the pair's state read now, never
 * from the change's verb, so a repeated, late or reordered change is harmless.
 *
 * ## Plan, then apply
 *
 * {@link planFollowPair} only reads. Shadow mode and the divergence report stop
 * there, and the leader weighs what a tick would do before any of it is applied
 * (its circuit breaker, `budget.ts`). {@link settleFollowPlans} spends that
 * budget for each round, applies the plans and then reads the acted pairs again,
 * repeating while Oxy answers differently: that is what ends a race with another
 * writer (an Undo that removed the row of a follow made again in between, a
 * legacy route) in the state Oxy holds.
 *
 * ## What each state is owed
 *
 *  - a remote follower: nothing, whatever the target is;
 *  - `deleted`: Undo everything held for the follower and the target id (Oxy
 *    names no actor, so rows are matched on the Oxy account their actor is
 *    linked to);
 *  - `following: false` on `remote`, `moved` or `local`: Undo what is held for
 *    any of the target's ids or actors;
 *  - `following: true` on `moved`: nothing, and never a Follow;
 *  - `following: true` on `remote`: a Follow of the primary actor and of the
 *    account's other transports, unless blocked, the follower is not a live local
 *    account, or one of the other reasons in {@link FollowSkipReason}.
 *
 * A pair whose follows all stand asks Oxy nothing more about the follower: there
 * is nothing it could change. A removal with fediverse sharing off deletes the
 * row and sends nothing.
 */

import type { PostContent } from '@mention/shared-types';
import { isNotFoundError } from '@oxy.so/core';
import type { FederationFollowPair, FederationFollowState } from '@oxy.so/contracts';
import type { NetworkConnector } from '@oxy.so/federation';
import { DeliveryAuthorizationDeniedError } from '@oxy.so/federation/node';
import { activityPubConnector } from '../../../connectors/activitypub/ActivityPubConnector';
import { isAbsoluteHttpUrl } from '../../../connectors/shared/url';
import {
  ensureTransportFollow,
  findStandingTransportFollow,
  otherTransportsIn,
  resolveTargetConnector,
  type LocalFollower,
} from '../../../connectors/transportFollows';
import { findActorByUri } from '../../../db/federation/actorRepository';
import {
  deleteFollowById,
  findOutboundFollowsOfTarget,
  type FederatedFollowRecord,
} from '../../../db/federation/followRepository';
import { mapWithConcurrency, mapWithConcurrencyByKey } from '../../../utils/concurrency';
import { logger } from '../../../utils/logger';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';
import { isAccountErased } from '../../accounts/accountErasure/erasedAccounts';
import { authorsMayFederate } from '../../posts/access/postPublicationPolicy';
import { isFediverseSharingEnabledFromUser } from '../fediverseSharing';
import {
  type FollowDemand,
  FOLLOW_SYNC_BUDGET_WAIT_MS,
  isFollowBreakerLatched,
  reserveFollowBudget,
} from './budget';
import { FollowSyncDeferredError } from './errors';
import { followPairKey, readFollowStates } from './feed';
import { clearFollowSending, markFollowSending, unconfirmedFollowSend } from './sendMarkers';

const LOG_PREFIX = '[FollowSync]';

/** How many times a pair whose state changed while it was applied is applied again. */
export const FOLLOW_CONVERGE_MAX_REPEATS = 3;
/** Pairs handled at once; pairs of one follower always run one after another. */
export const FOLLOW_CONVERGE_CONCURRENCY = 4;

/** Why a pair that disagrees, or could, is left as it is. */
export type FollowSkipReason =
  | 'federated_follower'
  | 'moved'
  | 'local'
  | 'blocked'
  | 'follower_missing'
  | 'follower_archived'
  | 'follower_erased'
  | 'target_gone'
  | 'sharing_disabled'
  | 'delivery_denied'
  | 'no_actor'
  | 'blocked_domain'
  | 'no_connector';

/**
 * What a pair is owed. `would_follow` and `would_unfollow` are what shadow mode
 * counts, and what enforce then does.
 */
export type FollowDecision =
  | 'already'
  | 'would_follow'
  | 'would_unfollow'
  | `skip:${FollowSkipReason}`;

export interface PlannedFollow {
  actorUri: string;
  connector: NetworkConnector<PostContent>;
  /** A `pending` row an earlier send of this Follow wrote and never saw queued. */
  unsent?: { rowId: string; since: Date };
}

export interface PlannedRemoval {
  row: FederatedFollowRecord;
  /** An `Undo(Follow)` is queued before the row goes; otherwise the row is only deleted. */
  sendUndo: boolean;
}

export interface FollowPlan {
  state: FederationFollowState;
  decision: FollowDecision;
  /** Set whenever something has to be signed as the follower. */
  follower?: LocalFollower;
  follows: PlannedFollow[];
  removals: PlannedRemoval[];
}

export interface FollowPlanOptions {
  /**
   * Something asked for this follow just now (a change in the feed), not a
   * re-read: see `ensureTransportFollow`.
   */
  resendStalePending: boolean;
  /**
   * Only counting (the divergence report): a Follow another process may still be
   * sending counts as standing instead of failing the pair.
   */
  readOnly?: boolean;
}

/** What Oxy says about a local follower. */
interface FollowerFacts {
  /** `null` when Oxy answers no such account. */
  username: string | null;
  sharing: boolean;
}

export interface FollowerReader {
  erased(followerId: string): Promise<boolean>;
  facts(followerId: string): Promise<FollowerFacts>;
  mayFederate(followerId: string): Promise<boolean>;
}

/** How a follower reader asks Oxy: the divergence report paces and retries. */
type OxyCall = <T>(read: () => Promise<T>) => Promise<T>;

/** One answer per follower for one planning pass: a list follow names one follower many times. */
export function createFollowerReader(call: OxyCall = (read) => read()): FollowerReader {
  const erasures = new Map<string, Promise<boolean>>();
  const facts = new Map<string, Promise<FollowerFacts>>();
  const policies = new Map<string, Promise<boolean>>();

  const readFacts = async (followerId: string): Promise<FollowerFacts> => {
    try {
      // Uncached, and NOT `isFediverseSharingEnabled`, which answers "enabled"
      // when Oxy cannot be asked: here that would send an Undo for somebody who
      // turned sharing off, so a failed read fails the pair and it is retried.
      const user = await call(() => getServiceOxyClient().users.get(followerId, { cache: false }));
      return {
        username: user?.username ?? null,
        sharing: isFediverseSharingEnabledFromUser(user),
      };
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      return { username: null, sharing: true };
    }
  };

  const once = <T>(
    held: Map<string, Promise<T>>,
    key: string,
    read: () => Promise<T>,
  ): Promise<T> => {
    let answer = held.get(key);
    if (!answer) {
      answer = read();
      held.set(key, answer);
    }
    return answer;
  };

  return {
    erased: (followerId) => once(erasures, followerId, () => isAccountErased(followerId)),
    facts: (followerId) => once(facts, followerId, () => readFacts(followerId)),
    mayFederate: (followerId) =>
      once(policies, followerId, () => call(() => authorsMayFederate([followerId]))),
  };
}

const skip = (state: FederationFollowState, reason: FollowSkipReason): FollowPlan => ({
  state,
  decision: `skip:${reason}`,
  follows: [],
  removals: [],
});

const already = (state: FederationFollowState): FollowPlan => ({
  state,
  decision: 'already',
  follows: [],
  removals: [],
});

/** The Follow of one actor a pair is owed, or `null` when its follow stands. */
async function owedFollow(
  followerId: string,
  actorUri: string,
  options: FollowPlanOptions,
): Promise<Pick<PlannedFollow, 'unsent'> | null> {
  const standing = await findStandingTransportFollow(followerId, actorUri, options);
  if (!standing) return {};
  if (standing.status !== 'pending' || standing.network !== 'activitypub') return null;
  const send = await unconfirmedFollowSend(followerId, actorUri, standing.updatedAt);
  if (!send) return null;
  if (send.waitMs === 0) return { unsent: { rowId: standing.id, since: send.since } };
  if (options.readOnly) return null;
  throw new FollowSyncDeferredError('A Follow of this account is still being sent', send.waitMs);
}

/** The Follows a `following: true`, `remote` pair is still owed. */
async function planFollows(
  state: FederationFollowState,
  options: FollowPlanOptions,
  followers: FollowerReader,
): Promise<FollowPlan> {
  // The kind is judged first: only a `remote` pair says anything about blocks.
  if (state.blocked) return skip(state, 'blocked');
  if (state.follower.status !== 'active') {
    return skip(
      state,
      state.follower.status === 'archived' ? 'follower_archived' : 'follower_missing',
    );
  }
  if (await followers.erased(state.followerId)) return skip(state, 'follower_erased');
  if (state.target.status !== 'active') return skip(state, 'target_gone');

  const primary = state.target.primaryActorUri;
  if (!primary) return skip(state, 'no_actor');
  // The primary actor and the other transports of THAT external account. Another
  // account of the same identity group (a linked cross-network one) is not one.
  const identity = {
    externalIdentities: state.target.actors.flatMap(({ actorUri, canonicalAcct }) =>
      canonicalAcct === null ? [] : [{ actorUri, canonicalAcct }],
    ),
  };

  const follows: PlannedFollow[] = [];
  let standing = false;
  let refused: FollowSkipReason | undefined;
  for (const actorUri of [primary, ...otherTransportsIn(identity, primary)]) {
    const owed = await owedFollow(state.followerId, actorUri, options);
    if (!owed) {
      standing = true;
      continue;
    }
    if (isAbsoluteHttpUrl(actorUri) && activityPubConnector.isBlockedActorUri(actorUri)) {
      refused ??= 'blocked_domain';
      continue;
    }
    const connector = await resolveTargetConnector(actorUri);
    if (!connector) {
      refused ??= 'no_connector';
      continue;
    }
    follows.push({ actorUri, connector, ...owed });
  }

  if (follows.length === 0) {
    if (standing || !refused) return already(state);
    return skip(state, refused);
  }

  // Asked only once something would be sent: a standing follow costs Oxy nothing.
  const facts = await followers.facts(state.followerId);
  if (facts.username === null) return skip(state, 'follower_missing');
  if (!facts.sharing) return skip(state, 'sharing_disabled');
  if (!(await followers.mayFederate(state.followerId))) return skip(state, 'delivery_denied');
  return {
    state,
    decision: 'would_follow',
    follower: { oxyUserId: state.followerId, username: facts.username },
    follows,
    removals: [],
  };
}

/** The rows held for the follower and any of the target's accounts or actors. */
function heldRows(state: FederationFollowState): Promise<FederatedFollowRecord[]> {
  return findOutboundFollowsOfTarget(state.followerId, {
    actorUris: state.target.actors.map((actor) => actor.actorUri),
    oxyUserIds: state.target.userIds,
  });
}

/** Whether Oxy's answer is that nothing should be followed. A deleted target is, whatever `following` says. */
function owesRemoval(state: FederationFollowState): boolean {
  return !state.follower.federated && (state.target.kind === 'deleted' || !state.following);
}

/**
 * The ids of the rows Oxy's answers ask to remove, whether or not each pair can
 * then be planned: what the breaker weighs. Reads only what is stored.
 */
export async function removalDemandOf(states: readonly FederationFollowState[]): Promise<string[]> {
  const results = await mapWithConcurrency(
    states.filter(owesRemoval),
    FOLLOW_CONVERGE_CONCURRENCY,
    async (state) => {
      const rows = await heldRows(state);
      // An erasure removes its own rows.
      if (rows.length === 0 || (await isAccountErased(state.followerId))) return [];
      return rows.map((row) => row.id);
    },
  );
  const ids = new Set<string>();
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
    for (const id of result.value) ids.add(id);
  }
  return [...ids];
}

/** What applying these plans spends of the budget. */
export function followDemandOf(plans: readonly FollowPlan[]): FollowDemand {
  return {
    removals: plans.flatMap((plan) => plan.removals.map(({ row }) => row.id)),
    follows: plans.flatMap((plan) =>
      plan.follows.map(({ actorUri }) => `${plan.state.followerId} ${actorUri}`),
    ),
  };
}

/** The rows a pair that follows nothing (any longer) still holds. */
async function planRemovals(
  state: FederationFollowState,
  followers: FollowerReader,
): Promise<FollowPlan> {
  const rows = await heldRows(state);
  if (rows.length === 0) return already(state);

  // The erasure removes these rows itself, with what it still needs them for.
  if (await followers.erased(state.followerId)) return skip(state, 'follower_erased');
  const facts = await followers.facts(state.followerId);

  const removals: PlannedRemoval[] = [];
  let held: FollowSkipReason | undefined;
  for (const row of rows) {
    // An atproto or Instagram follow is a local subscription: nothing was sent
    // for it. An ActivityPub row with no Follow id has nothing an Undo can name
    // (the delivery policy refuses one), and with sharing off nothing is sent.
    if (row.network !== 'activitypub' || !facts.sharing || !row.activityId) {
      removals.push({ row, sendUndo: false });
    } else if (facts.username === null) {
      held ??= 'follower_missing';
    } else if (!activityPubConnector.enabled) {
      held ??= 'no_connector';
    } else {
      removals.push({ row, sendUndo: true });
    }
  }

  if (removals.length === 0) return skip(state, held ?? 'no_connector');
  return {
    state,
    decision: 'would_unfollow',
    ...(facts.username === null
      ? {}
      : { follower: { oxyUserId: state.followerId, username: facts.username } }),
    follows: [],
    removals,
  };
}

/** What this pair is owed. Reads only. */
export async function planFollowPair(
  state: FederationFollowState,
  options: FollowPlanOptions,
  followers: FollowerReader = createFollowerReader(),
): Promise<FollowPlan> {
  // A remote account's follows come from its own network and are never sent back.
  if (state.follower.federated) return skip(state, 'federated_follower');
  const { kind } = state.target;
  if (owesRemoval(state)) return planRemovals(state, followers);
  // A follow still held on the account a verified Move left: never followed again.
  if (kind === 'moved') return skip(state, 'moved');
  if (kind === 'local') return skip(state, 'local');
  return planFollows(state, options, followers);
}

export interface PlannedPairs {
  plans: FollowPlan[];
  /** Pairs that could not be planned, by {@link followPairKey}. */
  failed: Map<string, unknown>;
}

/** {@link planFollowPair} for many pairs; one that cannot be read does not stop the rest. */
export async function planFollowPairs(
  states: readonly FederationFollowState[],
  options: FollowPlanOptions,
  followers: FollowerReader = createFollowerReader(),
): Promise<PlannedPairs> {
  const results = await mapWithConcurrency(states, FOLLOW_CONVERGE_CONCURRENCY, (state) =>
    planFollowPair(state, options, followers),
  );
  const planned: PlannedPairs = { plans: [], failed: new Map() };
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') planned.plans.push(result.value);
    else planned.failed.set(followPairKey(states[index]), result.reason);
  });
  return planned;
}

const hasActions = (plan: FollowPlan): boolean =>
  plan.follows.length > 0 || plan.removals.length > 0;

const hasInbox = (actor: { inboxUrl?: string; sharedInboxUrl?: string } | null): boolean =>
  Boolean(actor?.inboxUrl || actor?.sharedInboxUrl);

/**
 * Take one ActivityPub follow back: the Undo is queued, then the row goes.
 *
 * The row goes WITHOUT an Undo only on a definitive answer: this instance blocks
 * the origin, the delivery policy refuses the Undo, or no inbox is known and the
 * actor is gone for good (410, or already tombstoned). Everything else keeps the
 * row and rejects, so that it is tried again: an actor that cannot be read just
 * now, a host that does not answer, an inbox the safety check refuses. One that
 * never gets through stays in the retries until they run out, which is logged,
 * and the divergence report goes on counting its row.
 */
async function undoFollow(follower: LocalFollower, row: FederatedFollowRecord): Promise<void> {
  const actorUri = row.remoteActorUri;
  // A blocked origin is the engine's to answer: it removes the row and sends nothing.
  if (!activityPubConnector.isBlockedActorUri(actorUri)) {
    if (
      !hasInbox(await findActorByUri(actorUri)) &&
      !hasInbox(await activityPubConnector.fetchRemoteActor(actorUri))
    ) {
      // The fetch answers nothing for a gone actor and for a passing failure alike.
      if (!(await activityPubConnector.isActorGone(actorUri))) {
        throw new Error('No inbox is known to send the Undo to yet');
      }
      logger.info(`${LOG_PREFIX} removed a follow of a gone actor, with no inbox for its Undo`);
      await deleteFollowById(row.id);
      return;
    }
  }
  try {
    await activityPubConnector.deliverDurably({
      kind: 'follow.remove',
      localOxyUserId: follower.oxyUserId,
      localUsername: follower.username,
      targetActorUri: actorUri,
    });
  } catch (error) {
    if (!(error instanceof DeliveryAuthorizationDeniedError)) throw error;
    logger.info(`${LOG_PREFIX} removed a follow whose Undo the delivery policy refuses`);
    await deleteFollowById(row.id);
  }
}

/** Send one planned Follow, marked until it is seen into a delivery queue (`sendMarkers.ts`). */
async function sendFollow(
  follower: LocalFollower,
  { actorUri, connector, unsent }: PlannedFollow,
  options: FollowPlanOptions,
): Promise<void> {
  // Only ActivityPub queues a delivery after writing its row.
  const marked = connector.id === activityPubConnector.id;
  if (marked) await markFollowSending(follower.oxyUserId, actorUri, unsent?.since);
  try {
    await ensureTransportFollow(follower, actorUri, {
      connector,
      durable: true,
      resendStalePending: options.resendStalePending,
      unsentRowId: unsent?.rowId,
    });
  } catch (error) {
    if (!(error instanceof DeliveryAuthorizationDeniedError)) {
      // The engine takes back a row it could not queue: with none left, nothing
      // is unconfirmed, and a follow made later must not be taken for this one.
      if (marked && !(await findStandingTransportFollow(follower.oxyUserId, actorUri))) {
        await clearFollowSending(follower.oxyUserId, actorUri);
      }
      throw error;
    }
    // Refused before any row was written.
    logger.info(`${LOG_PREFIX} skipped a follow the delivery policy refuses`);
  }
  if (marked) await clearFollowSending(follower.oxyUserId, actorUri);
}

/** Do what one plan says. Every step is attempted; the first failure is thrown. */
async function applyPlan(plan: FollowPlan, options: FollowPlanOptions): Promise<void> {
  const failures: unknown[] = [];
  for (const { row, sendUndo } of plan.removals) {
    try {
      if (!sendUndo) await deleteFollowById(row.id);
      else if (plan.follower) await undoFollow(plan.follower, row);
    } catch (error) {
      failures.push(error);
    }
  }
  const { follower } = plan;
  if (follower) {
    for (const follow of plan.follows) {
      try {
        await sendFollow(follower, follow, options);
      } catch (error) {
        failures.push(error);
      }
    }
  }
  if (failures.length > 0) throw failures[0];
}

/** Whether two reads of a pair say the same about what it is owed. */
function sameFollowState(a: FederationFollowState, b: FederationFollowState): boolean {
  const facts = (state: FederationFollowState) =>
    JSON.stringify([
      state.following,
      state.blocked,
      state.follower.status,
      state.follower.federated,
      state.target.kind,
      state.target.status,
      [...state.target.userIds].sort(),
      state.target.primaryActorUri,
      state.target.actors.map((actor) => `${actor.actorUri} ${actor.canonicalAcct}`).sort(),
    ]);
  return facts(a) === facts(b);
}

export interface SettleOptions extends FollowPlanOptions {
  /** Asked before each pair; `false` leaves the remaining pairs undone (and failed). */
  keepGoing?: () => boolean;
}

/**
 * Apply plans, then read the acted pairs again and apply what changed, at most
 * {@link FOLLOW_CONVERGE_MAX_REPEATS} times. Each round spends its budget first
 * (`budget.ts`); a round with no room is left, and its pairs have not converged.
 *
 * @returns the pairs that did not converge, by {@link followPairKey}, each with
 *   why. The caller retries them.
 */
export async function settleFollowPlans(
  plans: readonly FollowPlan[],
  options: SettleOptions,
): Promise<Map<string, unknown>> {
  const failed = new Map<string, unknown>();
  let round = plans.filter(hasActions);

  for (let repeat = 0; round.length > 0; repeat += 1) {
    if (!(await reserveFollowBudget(followDemandOf(round)))) {
      const refusal = new FollowSyncDeferredError(
        'The follow sync budget has no room',
        FOLLOW_SYNC_BUDGET_WAIT_MS,
      );
      for (const plan of round) failed.set(followPairKey(plan.state), refusal);
      break;
    }
    const results = await mapWithConcurrencyByKey(
      round,
      FOLLOW_CONVERGE_CONCURRENCY,
      // One follower's pairs run in turn: two of them can match one row.
      (plan) => plan.state.followerId,
      async (plan) => {
        if (options.keepGoing && !options.keepGoing()) throw new Error('Follow sync stopped');
        await applyPlan(plan, options);
      },
    );
    const acted = round.filter((plan, index) => {
      const result = results[index];
      if (result.status === 'fulfilled') return true;
      failed.set(followPairKey(plan.state), result.reason);
      return false;
    });
    if (acted.length === 0) break;

    let states: Map<string, FederationFollowState>;
    try {
      states = await readFollowStates(acted.map((plan) => plan.state));
    } catch (error) {
      for (const plan of acted) failed.set(followPairKey(plan.state), error);
      break;
    }
    const changed = acted.flatMap((plan) => {
      const now = states.get(followPairKey(plan.state));
      return now && !sameFollowState(plan.state, now) ? [now] : [];
    });
    if (changed.length === 0) break;
    if (repeat === FOLLOW_CONVERGE_MAX_REPEATS) {
      for (const state of changed) {
        failed.set(followPairKey(state), new Error('The follow state kept changing'));
      }
      break;
    }
    const next = await planFollowPairs(changed, options);
    for (const [key, reason] of next.failed) failed.set(key, reason);
    round = next.plans.filter(hasActions);
  }
  return failed;
}

/** Converge one pair from its state read now: the retry job's body. Rejects unless it converged. */
export async function convergeFollowPair(pair: FederationFollowPair): Promise<void> {
  // Asked first: a latched breaker lets nothing through, so Oxy is not asked either.
  if (await isFollowBreakerLatched()) {
    throw new FollowSyncDeferredError(
      'The follow sync breaker is latched',
      FOLLOW_SYNC_BUDGET_WAIT_MS,
    );
  }
  const options = { resendStalePending: true };
  const states = await readFollowStates([pair]);
  const { plans, failed } = await planFollowPairs([...states.values()], options);
  const unsettled = await settleFollowPlans(plans, options);
  const [reason] = [...failed.values(), ...unsettled.values()];
  if (reason !== undefined) throw reason;
}
