/**
 * WHOSE INBOUND `Announce` AND `Update` MENTION DOES WORK FOR.
 *
 * A boost makes Mention resolve the booster and, when it does not hold the
 * boosted object, import it and resolve its author too. An `Update` resolves its
 * sender. Both are worth it only when somebody here asked: the booster or the
 * relaying community is followed, or the activity concerns something local.
 * Everything else is decided from rows already held, before any resolution,
 * fetch or write.
 *
 * `FEDERATION_INBOUND_GATE` is `off` (nothing is asked), `shadow` (default:
 * every verdict is counted and nothing changes) or `enforce`. Counts are
 * `federation_inbound_gate_total` by `activity`, `decision`, `reason` and
 * `mode`.
 */

import { eq } from 'drizzle-orm';
import { config } from '../../config';
import { findActorByUri } from '../../db/federation/actorRepository';
import { existsFollow, type FollowStatus } from '../../db/federation/followRepository';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';
import { didFromBridgyActorUri } from '../shared/bridgyActor';
import { extractLocalPostIdFromApUri } from './constants';

export type InboundGateActivity = 'announce' | 'relay' | 'update';

export type InboundGateVerdict =
  | {
      admit: true;
      reason:
        | 'followed-booster'
        | 'local-target'
        | 'followed-relayer'
        | 'followed-author'
        | 'addresses-local'
        | 'unjudged'
        | 'held-post'
        | 'known-actor';
    }
  | {
      admit: false;
      reason:
        | 'not-followed'
        | 'follow-pending'
        | 'unknown-local-target'
        | 'relay-not-followed'
        | 'update-unknown-post'
        | 'update-unknown-actor';
    };

/**
 * Whether the work an activity asks for is done: counts the verdict, and refuses
 * only in `enforce`. In `shadow` a verdict that cannot be read changes nothing;
 * in `enforce` it throws, so the inbox job retries.
 */
export async function admitInbound(
  activity: InboundGateActivity,
  judge: () => Promise<InboundGateVerdict>,
): Promise<boolean> {
  const mode = config.federation.inboundGate;
  if (mode === 'off') return true;
  let verdict: InboundGateVerdict;
  try {
    verdict = await judge();
  } catch (error) {
    if (mode === 'enforce') throw error;
    logger.warn('[Federation] inbound gate could not judge an activity', { activity, error });
    return true;
  }
  const decision = verdict.admit ? 'admit' : 'drop';
  metrics.incrementCounter('federation_inbound_gate_total', 1, {
    activity,
    decision,
    reason: verdict.reason,
    mode,
  });
  if (verdict.admit || mode !== 'enforce') return true;
  logger.debug('[Federation] inbound gate refused work', {
    activity,
    reason: verdict.reason,
  });
  return false;
}

/**
 * Whether a local user follows `actorUri` with one of `statuses`. A Bridgy Fed
 * actor is the Bluesky account it bridges, so a follow of that account's DID
 * counts as a follow of it.
 */
async function followedHere(
  actorUri: string,
  statuses: readonly FollowStatus[] = ['accepted'],
): Promise<boolean> {
  if (await existsFollow({ remoteActorUri: actorUri, direction: 'outbound', statuses })) {
    return true;
  }
  const did = didFromBridgyActorUri(actorUri);
  return did ? existsFollow({ remoteActorUri: did, direction: 'outbound', statuses }) : false;
}

/** A post written here: it carries no federation provenance. */
async function isLocalPost(postId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ actorUri: posts.federationActorUri, activityId: posts.federationActivityId })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);
  return row !== undefined && row.actorUri === null && row.activityId === null;
}

/**
 * A boost: kept for a followed booster (a followed community that boosts by IRI
 * is one) or a boost of a local post. `targetPostId` is the stored post the
 * boost names, if any.
 */
export async function judgeBoost(input: {
  boosterUri: string;
  targetUri: string;
  targetPostId: string | null;
}): Promise<InboundGateVerdict> {
  if (await followedHere(input.boosterUri)) return { admit: true, reason: 'followed-booster' };
  if (input.targetPostId && (await isLocalPost(input.targetPostId))) {
    return { admit: true, reason: 'local-target' };
  }
  if (extractLocalPostIdFromApUri(input.targetUri)) {
    return { admit: false, reason: 'unknown-local-target' };
  }
  const pending = await followedHere(input.boosterUri, ['pending']);
  return { admit: false, reason: pending ? 'follow-pending' : 'not-followed' };
}

/**
 * A community's relayed `Create`, asked BEFORE the activity is verified (which
 * may fetch it from its own origin). The same grounds the `Create` itself is
 * kept on, read from the embedded copy; a copy that embeds no object cannot be
 * judged yet and passes to that gate.
 */
export async function judgeRelayedCreate(input: {
  relayerUri: string;
  authorUri: string | undefined;
  hasObject: boolean;
  addressesLocal: boolean;
}): Promise<InboundGateVerdict> {
  if (await followedHere(input.relayerUri)) return { admit: true, reason: 'followed-relayer' };
  if (!input.hasObject) return { admit: true, reason: 'unjudged' };
  if (input.addressesLocal) return { admit: true, reason: 'addresses-local' };
  if (input.authorUri && (await followedHere(input.authorUri))) {
    return { admit: true, reason: 'followed-author' };
  }
  return { admit: false, reason: 'relay-not-followed' };
}

/** A profile `Update` refreshes an actor held here; it never introduces one. */
export async function judgeProfileUpdate(actorUri: string): Promise<InboundGateVerdict> {
  return (await findActorByUri(actorUri))
    ? { admit: true, reason: 'known-actor' }
    : { admit: false, reason: 'update-unknown-actor' };
}
