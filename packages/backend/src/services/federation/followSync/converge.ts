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
 * there, and the leader counts planned removals before any is applied (its
 * circuit breaker). {@link settleFollowPlans} applies plans and then reads the
 * acted pairs again, repeating while Oxy answers differently: that is what ends
 * a race with another writer (an Undo that removed the row of a follow made
 * again in between, a legacy route) in the state Oxy holds.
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
 * A removal with fediverse sharing off deletes the row and sends nothing.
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
import { followPairKey, readFollowStates } from './feed';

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
}

/** What Mention has to know about a local follower. */
interface FollowerFacts {
  erased: boolean;
  /** `null` when Oxy answers no such account. */
  username: string | null;
  sharing: boolean;
}

interface FollowerReader {
  facts(followerId: string): Promise<FollowerFacts>;
  mayFederate(followerId: string): Promise<boolean>;
}

/** One answer per follower for one planning pass: a list follow names one follower many times. */
function createFollowerReader(): FollowerReader {
  const facts = new Map<string, Promise<FollowerFacts>>();
  const policies = new Map<string, Promise<boolean>>();

  const readFacts = async (followerId: string): Promise<FollowerFacts> => {
    const erased = await isAccountErased(followerId);
    if (erased) return { erased, username: null, sharing: false };
    try {
      // Uncached, and NOT `isFediverseSharingEnabled`, which answers "enabled"
      // when Oxy cannot be asked: here that would send an Undo for somebody who
      // turned sharing off, so a failed read fails the pair and it is retried.
      const user = await getServiceOxyClient().users.get(followerId, { cache: false });
      return {
        erased,
        username: user?.username ?? null,
        sharing: isFediverseSharingEnabledFromUser(user),
      };
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      return { erased, username: null, sharing: true };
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
    facts: (followerId) => once(facts, followerId, () => readFacts(followerId)),
    mayFederate: (followerId) => once(policies, followerId, () => authorsMayFederate([followerId])),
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
  const facts = await followers.facts(state.followerId);
  if (facts.erased) return skip(state, 'follower_erased');
  if (state.target.status !== 'active') return skip(state, 'target_gone');
  if (facts.username === null) return skip(state, 'follower_missing');
  if (!facts.sharing) return skip(state, 'sharing_disabled');
  if (!(await followers.mayFederate(state.followerId))) return skip(state, 'delivery_denied');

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
    if (await findStandingTransportFollow(state.followerId, actorUri, options)) {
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
    follows.push({ actorUri, connector });
  }

  if (follows.length === 0) {
    if (standing || !refused) return already(state);
    return skip(state, refused);
  }
  return {
    state,
    decision: 'would_follow',
    follower: { oxyUserId: state.followerId, username: facts.username },
    follows,
    removals: [],
  };
}

/** The rows a pair that follows nothing (any longer) still holds. */
async function planRemovals(
  state: FederationFollowState,
  followers: FollowerReader,
): Promise<FollowPlan> {
  const rows = await findOutboundFollowsOfTarget(state.followerId, {
    actorUris: state.target.actors.map((actor) => actor.actorUri),
    oxyUserIds: state.target.userIds,
  });
  if (rows.length === 0) return already(state);

  const facts = await followers.facts(state.followerId);
  // The erasure removes these rows itself, with what it still needs them for.
  if (facts.erased) return skip(state, 'follower_erased');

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
  // A deleted target is owed its Undo whatever `following` says.
  if (kind === 'deleted' || !state.following) return planRemovals(state, followers);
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
): Promise<PlannedPairs> {
  const followers = createFollowerReader();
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
 * Take one ActivityPub follow back: the Undo is queued, then the row goes. A row
 * whose Undo can never be sent is removed instead of being retried for ever.
 */
async function undoFollow(follower: LocalFollower, row: FederatedFollowRecord): Promise<void> {
  const actorUri = row.remoteActorUri;
  // A blocked origin is the engine's to answer: it removes the row and sends nothing.
  if (!activityPubConnector.isBlockedActorUri(actorUri)) {
    if (
      !hasInbox(await findActorByUri(actorUri)) &&
      !hasInbox(await activityPubConnector.fetchRemoteActor(actorUri))
    ) {
      logger.info(`${LOG_PREFIX} removed a follow with no inbox to send its Undo to`);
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
  for (const { actorUri, connector } of follower ? plan.follows : []) {
    try {
      await ensureTransportFollow(follower as LocalFollower, actorUri, {
        connector,
        durable: true,
        resendStalePending: options.resendStalePending,
      });
    } catch (error) {
      if (error instanceof DeliveryAuthorizationDeniedError) {
        logger.info(`${LOG_PREFIX} skipped a follow the delivery policy refuses`);
        continue;
      }
      failures.push(error);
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
 * {@link FOLLOW_CONVERGE_MAX_REPEATS} times.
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
  const options = { resendStalePending: true };
  const states = await readFollowStates([pair]);
  const { plans, failed } = await planFollowPairs([...states.values()], options);
  const unsettled = await settleFollowPlans(plans, options);
  const [reason] = [...failed.values(), ...unsettled.values()];
  if (reason !== undefined) throw reason;
}
