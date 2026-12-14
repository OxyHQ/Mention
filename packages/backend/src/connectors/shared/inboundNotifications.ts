/**
 * The notifications an inbound federated interaction sends to the people here
 * it concerns — the same ones the native like, boost, reply, quote, mention and
 * follow send, through the same utils (`utils/notificationUtils`). One copy for
 * every network: an ActivityPub inbox activity and a Bluesky record from
 * Jetstream notify alike.
 *
 * Every function is best-effort and NEVER throws: the interaction is already
 * stored, so a notification failure must not fail (and retry) it. Blocks either
 * way and self-notification are refused by `createNotification` itself.
 *
 * `notificationUtils` is imported lazily: it reaches the `server` singleton, and
 * the connectors are themselves pulled in by `server` (a load-time cycle).
 */

import { isMentionBroadcast } from '@mention/shared-types/mentions';
import { loadPostRecord } from '../../db/posts/postRepository';
import { isFediverseSharingEnabled } from '../../services/federation/fediverseSharing';
import { logger } from '../../utils/logger';
import { getNotificationRecipients, normalizeAuthorship } from '../../utils/postAuthorship';

/** The local users, of these, whose fediverse-sharing consent is on. Fails open per user. */
export async function fediverseSharingConsented(oxyUserIds: readonly string[]): Promise<string[]> {
  const consented = await Promise.all(
    oxyUserIds.map(async (id) => ((await isFediverseSharingEnabled(id)) ? id : null)),
  );
  return consented.filter((id): id is string => id !== null);
}

/**
 * Notify the LOCAL owner (and accepted collaborators) of `postId` about a NEW
 * inbound engagement, as the native like/boost/reply/quote does
 * (`createPostAuthorNotifications`).
 *
 * No-op when the post is gone or is itself a federated copy (`federation != null`):
 * its "owner" is a remote account with no inbox here. Callers have already
 * checked consent and resolved the actor.
 *
 * `postId` is the post whose owner is told (a like/boost/quote target, or a
 * reply's PARENT); `entityId` is what the notification points at (the target
 * post for like/boost/quote, the new reply for a reply) — the native shapes.
 *
 * Resolves to the users it addressed (empty when it skipped or failed), so a
 * reply's mention pass can leave out the people who just heard about it.
 */
export async function notifyLocalPostOwnerOfEngagement(
  postId: string,
  actorOxyUserId: string,
  type: 'like' | 'boost' | 'reply' | 'quote',
  entityId: string,
  entityType: 'post' | 'reply',
): Promise<string[]> {
  try {
    const post = await loadPostRecord(postId);
    if (!post || post.federation != null) return [];

    const { createPostAuthorNotifications } = await import('../../utils/notificationUtils.js');
    await createPostAuthorNotifications(post.authorship, {
      actorId: actorOxyUserId,
      type,
      entityId,
      entityType,
    });
    return getNotificationRecipients(normalizeAuthorship(post.authorship));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn('[Federation] engagement notification failed', { type, error: message });
    return [];
  }
}

/**
 * Notify LOCAL users @mentioned by an inbound federated post, as the native
 * compose path does (`createMentionNotifications`). Each is gated on their own
 * fediverse-sharing consent (failing open per user on an Oxy outage).
 *
 * `postMentionCount` is the post's TOTAL distinct resolved mentions, the
 * denominator of the broadcast rule (`isMentionBroadcast`): a post addressing 30
 * people must not slip past the cap on the strength of its one local recipient.
 * `repliedToIds` were told about the post as a reply and get no mention on top.
 */
export async function notifyLocalMentionedUsers(
  localMentionIds: string[],
  postMentionCount: number,
  actorOxyUserId: string,
  entityId: string,
  entityType: 'post' | 'reply',
  repliedToIds: readonly string[] = [],
): Promise<void> {
  try {
    if (isMentionBroadcast(postMentionCount)) {
      logger.warn('[Federation] suppressed mention notifications for a broadcast note', {
        mentioned: postMentionCount,
        local: localMentionIds.length,
      });
      return;
    }

    const consented = await fediverseSharingConsented(localMentionIds);
    if (consented.length === 0) return;

    const { createMentionNotifications } = await import('../../utils/notificationUtils.js');
    await createMentionNotifications(consented, entityId, actorOxyUserId, entityType, repliedToIds);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn('[Federation] mention notification failed', { error: message });
  }
}

/** Tell `localUserId` that `followerOxyUserId` followed them, as a native follow does. */
export async function notifyLocalUserOfFollow(
  localUserId: string,
  followerOxyUserId: string,
): Promise<void> {
  try {
    const { createNotification } = await import('../../utils/notificationUtils.js');
    await createNotification({
      recipientId: localUserId,
      actorId: followerOxyUserId,
      type: 'follow',
      entityId: followerOxyUserId,
      entityType: 'profile',
    });
  } catch (err) {
    logger.warn('[Federation] follow notification failed', { error: err });
  }
}
