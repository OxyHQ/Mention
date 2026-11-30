/**
 * The guard on `POST /federation/unfollow` while the server mirrors follows
 * (`FEDERATION_FOLLOW_SYNC=enforce`).
 *
 * The app still calls that route beside its Oxy write. While the Oxy follow edge
 * stands, an unfollow arriving here is early (it overtook the Oxy write) or
 * misfired (another account), so nothing is sent: when the edge really goes, the
 * feed applies it. Only a person's own session is guarded; a connector's or a
 * service's unfollow moves no Oxy edge, so guarding it would leave it undone.
 */

import { config } from '../../../config';
import { storedActorRef } from '../../../connectors/transportFollows';
import { findActorByUriOrAcct } from '../../../db/federation/actorRepository';
import { logger } from '../../../utils/logger';
import { callerOxyUser } from '../../../utils/oxyHelpers';
import { followPairKey, readFollowStates } from './feed';

/** A person is waiting on the answer. */
const GUARD_READ_TIMEOUT_MS = 5_000;

/**
 * Whether this session unfollow must send nothing because Oxy says `followerId`
 * still follows the account `target` names. `false` whenever that does not hold
 * or cannot be established (not enforcing, not a person's session, an actor
 * Mention has linked to no Oxy account, Oxy not answering): the route then
 * behaves as it always did.
 */
export async function isEarlySessionUnfollow(
  req: Parameters<typeof callerOxyUser>[0],
  followerId: string,
  target: string,
): Promise<boolean> {
  if (config.federation.followSync !== 'enforce' || !callerOxyUser(req)) return false;
  try {
    const actor = await findActorByUriOrAcct(storedActorRef(target));
    if (!actor?.oxyUserId) return false;
    const pair = { followerId, targetId: actor.oxyUserId };
    const states = await readFollowStates([pair], { timeoutMs: GUARD_READ_TIMEOUT_MS });
    return states.get(followPairKey(pair))?.following === true;
  } catch (error) {
    logger.warn('[FollowSync] could not read a follow before an unfollow; applying it', {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
