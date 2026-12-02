import type { PostContent } from '@mention/shared-types';
import type { NetworkConnector } from '@oxy.so/federation';
import { findActorByUri, findActorByUriOrAcct } from '../db/federation/actorRepository';
import {
  findFollow,
  type FederatedFollowRecord,
  type FollowStatus,
} from '../db/federation/followRepository';
import { logger } from '../utils/logger';
import { normalizeFederatedAcct } from './activitypub/helpers';
import { isAtprotoHandle, isAtUri } from './atproto/constants';
import { connectorRegistry } from './index';
import { instagramGraphConnector } from './instagram/InstagramGraphConnector';
import { lookupOxyIdentities } from './oxyIdentity';
import { isAbsoluteHttpUrl } from './shared/url';

/**
 * FOLLOWING A PERSON IS FOLLOWING EVERY TRANSPORT THEY ARE REACHED THROUGH.
 *
 * One account on another network can reach Mention through several transports
 * at once: an X account through bird.makeup and mastox.eu, a Bluesky account
 * natively and through Bridgy Fed. Each carries something the others do not —
 * bird.makeup delivers retweets as `Announce`s of the original, mastox.eu has an
 * outbox to read history from — so a follow subscribes to all of them, and an
 * unfollow undoes all of them. The posts they deliver meet on their upstream
 * key (`./shared/upstreamPostKey.ts`).
 *
 * Which transports an account has is Oxy's answer, not Mention's: Oxy registers
 * every transport it verifies under the account's `canonicalAcct` and lists them
 * in `externalIdentities`. Mention never derives one.
 */

/** How long a Follow stays unanswered before an explicit trigger sends it again. */
const PENDING_FOLLOW_RESEND_AFTER_MS = 24 * 60 * 60 * 1000;

/** The account holder following or unfollowing. */
export interface LocalFollower {
  oxyUserId: string;
  username: string;
}

/**
 * Resolve the connector that owns a follow/unfollow target. Prefers the stored
 * `federated_actors.protocol` (authoritative once an actor is known), falling back
 * to shape-based `matches` (an http URI → ActivityPub, a DID → atproto).
 */
export async function resolveTargetConnector(
  target: string,
): Promise<NetworkConnector<PostContent> | undefined> {
  const stored = await findActorByUri(target);
  if (stored?.protocol) {
    const byProtocol = connectorRegistry
      .list()
      .find((connector) => connector.id === stored.protocol);
    if (byProtocol) return byProtocol;
  }
  return connectorRegistry.connectorFor(target);
}

/**
 * The OTHER transport actors of the account `actorUri` is one transport of:
 * every source Oxy lists under the same `canonicalAcct`. Empty when Oxy does not
 * know `actorUri`. Another account the same person holds on another network (a
 * proven cross-network link) is a different account and is not included.
 */
export async function otherTransportsOf(actorUri: string): Promise<string[]> {
  const [identity] = await lookupOxyIdentities([actorUri]);
  return otherTransportsIn(identity, actorUri);
}

/** {@link otherTransportsOf}, read off an Oxy lookup answer the caller already holds. */
export function otherTransportsIn(
  identity:
    | { externalIdentities: ReadonlyArray<{ actorUri: string; canonicalAcct: string }> }
    | undefined,
  actorUri: string,
): string[] {
  const own = identity?.externalIdentities.find((source) => source.actorUri === actorUri);
  if (!identity || !own) return [];
  return [
    ...new Set(
      identity.externalIdentities
        .filter((source) => source.canonicalAcct === own.canonicalAcct)
        .map((source) => source.actorUri)
        .filter((uri) => uri !== actorUri),
    ),
  ];
}

/**
 * Follow one transport actor through the connector that owns it. A followed
 * kilogram (Instagram-bridge) actor also gets its history from the Graph API:
 * the bridge only pushes what is posted after the follow, and the Instagram
 * connector backfills its own follows inside `deliver`.
 *
 * `durable` is for a caller that exits right after (a one-shot): the follow is
 * in the connector's delivery queue before this resolves, where the connector
 * offers that (`deliverDurably`). A request leaves delivery to the background.
 */
export async function followTransport(
  follower: LocalFollower,
  actorUri: string,
  connector?: NetworkConnector<PostContent>,
  options: { durable?: boolean } = {},
): Promise<void> {
  const owner = connector ?? (await resolveTargetConnector(actorUri));
  if (!owner) throw new Error('No connector owns this follow target');
  const event = {
    kind: 'follow.add' as const,
    localOxyUserId: follower.oxyUserId,
    localUsername: follower.username,
    targetActorUri: actorUri,
  };
  const durable = (owner as { deliverDurably?: NetworkConnector<PostContent>['deliver'] })
    .deliverDurably;
  await (options.durable && durable ? durable.call(owner, event) : owner.deliver(event));
}

/** Start the Graph history backfill a followed kilogram actor needs (see {@link followTransport}). */
export function backfillFollowedTransport(
  connector: NetworkConnector<PostContent>,
  actorUri: string,
): void {
  if (connector.id !== instagramGraphConnector.id) {
    void instagramGraphConnector.backfillOnFollow(actorUri);
  }
}

/** The spelling of a follow target a stored actor is found by: its URI, or its `acct`. */
export function storedActorRef(target: string): string {
  if (isAbsoluteHttpUrl(target)) return target;
  if (isAtUri(target)) return storedActorRef(target.slice('at://'.length).split('/')[0]);
  if (isAtprotoHandle(target)) return target.toLowerCase();
  return normalizeFederatedAcct(target) ?? target;
}

/**
 * The follower's outbound rows for `target`: the one recorded under that exact id,
 * then the one under the URI of the stored actor `target` is a handle of. Reads
 * only what is stored.
 */
async function findTransportFollows(
  followerOxyUserId: string,
  target: string,
): Promise<FederatedFollowRecord[]> {
  const exact = await findFollow(followerOxyUserId, target, 'outbound');
  const actor = await findActorByUriOrAcct(storedActorRef(target));
  const byActor =
    actor && actor.uri !== target
      ? await findFollow(followerOxyUserId, actor.uri, 'outbound')
      : null;
  return [exact, byActor].filter((row) => row !== null);
}

/** Whether a stored follow still does its job, so that nothing needs sending. */
async function followStands(
  row: FederatedFollowRecord,
  { resendStalePending = false, unsentRowId }: StandingFollowOptions = {},
): Promise<boolean> {
  if (row.status === 'rejected') return false;
  if (row.status === 'pending' && row.id === unsentRowId) return false;
  // An atproto or Instagram follow is a local subscription, synced through the
  // actor stored under its id. One recorded while that actor could not be read
  // does nothing.
  if (row.network !== 'activitypub') {
    return Boolean((await findActorByUri(row.remoteActorUri))?.oxyUserId);
  }
  if (row.status === 'accepted' || !resendStalePending) return true;
  if (Date.now() - row.updatedAt.getTime() > PENDING_FOLLOW_RESEND_AFTER_MS) return false;
  // A Follow is delivered once the actor's inbox is known: with no stored actor,
  // this one never left.
  return (await findActorByUri(row.remoteActorUri)) !== null;
}

/**
 * The stored follow of `target` that still does its job, or `null` when a follow
 * is owed. Reads only what is stored.
 */
export async function findStandingTransportFollow(
  followerOxyUserId: string,
  target: string,
  options: StandingFollowOptions = {},
): Promise<FederatedFollowRecord | null> {
  return firstStanding(await findTransportFollows(followerOxyUserId, target), options);
}

async function firstStanding(
  rows: readonly FederatedFollowRecord[],
  options: StandingFollowOptions,
): Promise<FederatedFollowRecord | null> {
  for (const row of rows) {
    if (await followStands(row, options)) return row;
  }
  return null;
}

/** What makes a stored follow count as owed again. */
export interface StandingFollowOptions {
  /**
   * Something asked for this follow just now (a person, or a new follow event),
   * not a re-read: an ActivityPub Follow is sent again if it has been pending for
   * over 24 h, or never left because its actor is not stored.
   */
  resendStalePending?: boolean;
  /** A `pending` row whose Follow is known never to have reached a delivery queue. */
  unsentRowId?: string;
}

export interface EnsureTransportFollowOptions extends StandingFollowOptions {
  /** The connector that owns the target, when the caller already resolved it. */
  connector?: NetworkConnector<PostContent>;
  /**
   * See {@link followTransport}. Rejects unless the Follow is in a delivery queue,
   * or the subscription has its actor, so that a retry sends it again.
   */
  durable?: boolean;
}

/** `actorUri` is the id the follow is stored under. */
export type EnsuredTransportFollow =
  | { sent: true; actorUri: string }
  | { sent: false; actorUri: string; status: FollowStatus };

/**
 * Follow one transport actor unless a follow of it already stands (see
 * `followStands`): no row, a `rejected` one, a subscription without its actor, or,
 * with `resendStalePending`, an unanswered ActivityPub Follow. A standing follow
 * gets nothing at all — no delivery, no row write, no history backfill. Sending
 * again would put an `accepted` ActivityPub row back to `pending`.
 */
export async function ensureTransportFollow(
  follower: LocalFollower,
  target: string,
  options: EnsureTransportFollowOptions = {},
): Promise<EnsuredTransportFollow> {
  const rows = await findTransportFollows(follower.oxyUserId, target);
  const standing = await firstStanding(rows, options);
  if (standing) {
    return { sent: false, actorUri: standing.remoteActorUri, status: standing.status };
  }

  const connector = options.connector ?? (await resolveTargetConnector(target));
  if (!connector) throw new Error('No connector owns this follow target');
  await followTransport(follower, target, connector, { durable: options.durable });
  // Read after delivery, which is what stores an actor seen for the first time.
  const actor = await findActorByUriOrAcct(storedActorRef(target));
  const actorUri = actor?.uri ?? rows[0]?.remoteActorUri ?? target;
  // An ActivityPub durable delivery rejects by itself. A subscription records its
  // row even when the actor could not be read.
  if (options.durable && connector.id !== 'activitypub') {
    const row = await findFollow(follower.oxyUserId, actorUri, 'outbound');
    if (!row || !(await followStands(row))) {
      throw new Error('The follow subscription was recorded without its actor');
    }
  }
  backfillFollowedTransport(connector, actorUri);
  return { sent: true, actorUri };
}

/**
 * Follow (or unfollow) every other transport of the account `actorUri` belongs
 * to, after the caller handled `actorUri` itself. Each transport is attempted on
 * its own; one that fails is logged and the rest still run. A follow goes through
 * {@link ensureTransportFollow}, so a transport already followed is left alone. An
 * unfollow undoes only the transports this follower actually follows. Never throws.
 *
 * @returns how many transports were changed.
 */
export async function syncOtherTransports(
  follower: LocalFollower,
  actorUri: string,
  action: 'follow' | 'unfollow',
  options: Pick<EnsureTransportFollowOptions, 'durable' | 'resendStalePending'> = {},
): Promise<number> {
  let others: string[];
  try {
    others = await otherTransportsOf(actorUri);
  } catch (err) {
    logger.warn('[Federation] could not list the account transports to follow', { err });
    return 0;
  }
  let changed = 0;
  for (const uri of others) {
    try {
      const connector = await resolveTargetConnector(uri);
      if (!connector) continue;
      if (action === 'follow') {
        const { sent } = await ensureTransportFollow(follower, uri, { ...options, connector });
        if (!sent) continue;
      } else {
        if (!(await findFollow(follower.oxyUserId, uri, 'outbound'))) continue;
        await connector.deliver({
          kind: 'follow.remove',
          localOxyUserId: follower.oxyUserId,
          localUsername: follower.username,
          targetActorUri: uri,
        });
      }
      changed += 1;
    } catch (err) {
      logger.warn(`[Federation] could not ${action} one transport of an account`, { err });
    }
  }
  return changed;
}
