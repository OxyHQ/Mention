/**
 * The guard on `POST /federation/unfollow` while the server mirrors follows
 * (`FEDERATION_FOLLOW_SYNC=enforce`).
 *
 * The app still calls that route beside its Oxy write. While the Oxy follow edge
 * stands, an unfollow arriving here is early (it overtook the Oxy write) or
 * misfired (another account), so nothing is sent: when the edge really goes, the
 * feed applies it. Only a person's own session is guarded; a connector's or a
 * service's unfollow moves no Oxy edge, so guarding it would leave it undone.
 *
 * The read spends the request budget the feed lives on, so each process makes a
 * bounded number of them and stops for a while when Oxy throttles. An unfollow
 * that cannot be judged now sends NOTHING now: the pair is queued, and the retry
 * worker applies whatever its state, read then, owes it. Nothing that cannot be
 * taken back is sent on a guess.
 */

import { config } from '../../../config';
import { storedActorRef } from '../../../connectors/transportFollows';
import { findActorByUriOrAcct } from '../../../db/federation/actorRepository';
import { enqueueFollowSyncRetry } from '../../../queue/producers';
import { logger } from '../../../utils/logger';
import { callerOxyUser } from '../../../utils/oxyHelpers';
import { followSyncErrorReason, isOxyThrottled, oxyRetryAfterMs } from './errors';
import { followPairKey, readFollowStates } from './feed';

/** A person is waiting on the answer. */
const GUARD_READ_TIMEOUT_MS = 5_000;
/** The reads one process makes in a minute: a twentieth of Oxy's allowance. */
export const FOLLOW_GUARD_READS_PER_MINUTE = 30;
/** How long a process asks nothing after Oxy throttled it, unless Oxy named longer. */
export const FOLLOW_GUARD_THROTTLE_PAUSE_MS = 60_000;

const reads = { minute: 0, made: 0, pausedUntil: 0 };

/** Take one of this minute's reads, if there is one. */
function takeRead(now = Date.now()): boolean {
  if (now < reads.pausedUntil) return false;
  const minute = Math.floor(now / 60_000);
  if (minute !== reads.minute) {
    reads.minute = minute;
    reads.made = 0;
  }
  if (reads.made >= FOLLOW_GUARD_READS_PER_MINUTE) return false;
  reads.made += 1;
  return true;
}

/** Test seam: forget the reads made and any pause. */
export function resetFollowGuardForTests(): void {
  Object.assign(reads, { minute: 0, made: 0, pausedUntil: 0 });
}

/**
 * What the route does with an unfollow: `apply` it as it always did (not
 * enforcing, not a person's session, an actor linked to no Oxy account, or Oxy
 * says the follow is gone); `ignore` it, answering success and sending nothing
 * (Oxy says the follow stands, or the pair is queued to be judged later);
 * `unavailable`, it can be neither judged nor queued, and the caller tries again.
 */
export type SessionUnfollowVerdict = 'apply' | 'ignore' | 'unavailable';

export async function judgeSessionUnfollow(
  req: Parameters<typeof callerOxyUser>[0],
  followerId: string,
  target: string,
): Promise<SessionUnfollowVerdict> {
  if (config.federation.followSync !== 'enforce' || !callerOxyUser(req)) return 'apply';
  const actor = await findActorByUriOrAcct(storedActorRef(target));
  if (!actor?.oxyUserId) return 'apply';
  const pair = { followerId, targetId: actor.oxyUserId };

  if (takeRead()) {
    try {
      const states = await readFollowStates([pair], { timeoutMs: GUARD_READ_TIMEOUT_MS });
      return states.get(followPairKey(pair))?.following === true ? 'ignore' : 'apply';
    } catch (error) {
      if (isOxyThrottled(error)) {
        reads.pausedUntil =
          Date.now() + Math.max(oxyRetryAfterMs(error) ?? 0, FOLLOW_GUARD_THROTTLE_PAUSE_MS);
      }
      logger.warn('[FollowSync] could not read a follow before an unfollow; queueing it', {
        reason: followSyncErrorReason(error),
      });
    }
  }
  const queued = await enqueueFollowSyncRetry(pair).catch(() => false);
  return queued ? 'ignore' : 'unavailable';
}
