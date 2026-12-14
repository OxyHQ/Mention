/**
 * The like write path: `POST /posts/:id/like` and its undo. The like itself is
 * `PostEngagementCommandService`; the notification, affinity and socket
 * fan-out that a like triggers are wired here.
 */

import type { Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import {
  userPreferenceService,
  readInteractionSurface,
} from '../../services/feed/UserPreferenceService';
import { affinityEventService } from '../../services/feed/AffinityEventService';
import { logger } from '../../utils/logger';
import {
  emitPostEngagement,
  POST_ENGAGEMENT_EVENTS,
} from '../../services/engagement/postEngagementBroadcast';
import {
  EngagementPostNotFoundError,
  engagementTargetId,
  likePostCommand,
  unlikePostCommand,
} from '../../services/engagement/PostEngagementCommandService';
import type { EngagementPostSnapshot } from '../../services/engagement/PostEngagementCommandService';
import { canRequestReadPost } from '../../services/posts/access/postReadAccess';
import { composeShownCounts, loadShownOrigins } from '../../services/engagement/shownEngagement';
import {
  loadEngagementCountPrivacy,
  visibleEngagementCounts,
} from '../../services/engagement/engagementCountPrivacy';

/**
 * The likes a response may carry: composed with the origin's totals and `null`
 * when the author hides them, the same answer the post DTO and the realtime
 * broadcast give.
 */
async function visibleLikesCount(postId: string, post: EngagementPostSnapshot) {
  const [privacy, origins] = await Promise.all([
    loadEngagementCountPrivacy(post.oxyUserId),
    // Only an imported post has origin totals.
    loadShownOrigins(post.federationActivityId ? [postId] : []),
  ]);
  const counts = visibleEngagementCounts(
    composeShownCounts({ likes: post.statsLikesCount }, origins.get(postId)),
    privacy,
  );
  return { likesCount: counts.likes ?? null };
}

/**
 * Apply an idempotent like command. The relationship, counter and durable
 * outbox event commit in one transaction; MTN, notifications and federation
 * are delivered asynchronously from that event.
 *
 * Mention has no downvote: `value: -1`, which app versions shipped before it was
 * retired still send, is refused rather than taken as a like.
 */
export const likePost = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    if (req.body?.value === -1) {
      return res.status(400).json({ message: 'Mention has no downvote' });
    }

    // A repost's like is its original's, the post every client draws for it.
    const postId = await engagementTargetId(req.params.id as string);
    const surface = readInteractionSurface(req.body);

    // A post the viewer may not read answers exactly as a missing one.
    if (!(await canRequestReadPost(req, postId))) throw new EngagementPostNotFoundError(postId);
    const result = await likePostCommand({ userId, postId, source: surface });

    if (result.changed && result.likeId) {
      const postOwnerId = result.post.oxyUserId;
      if (postOwnerId) {
        void affinityEventService
          .record({
            fromUserId: userId,
            toUserId: postOwnerId,
            type: 'like',
            eventId: `like:${result.likeId}`,
          })
          .catch(() => undefined);
      }
    }

    // Learn only from a newly committed like. Idempotent retries must not
    // inflate the viewer's positive preference signal.
    if (result.changed) {
      void userPreferenceService
        .recordInteraction(userId, postId, 'like', { surface })
        .catch((error) => logger.warn('Failed to record interaction for preferences', error));
    }

    // Everyone watching this post gets the count the transaction just wrote. An
    // unchanged like moved nothing and is not announced.
    if (result.changed) {
      emitPostEngagement({
        event: POST_ENGAGEMENT_EVENTS.LIKED,
        postId,
        ...(result.post.oxyUserId ? { authorOxyUserId: result.post.oxyUserId } : {}),
        imported: Boolean(result.post.federationActivityId),
        counts: { likes: result.post.statsLikesCount },
        actorId: userId,
      });
    }

    res.json({
      message: result.changed ? 'Post liked successfully' : 'Post already liked',
      ...(await visibleLikesCount(postId, result.post)),
      liked: true,
    });
  } catch (error) {
    if (error instanceof EngagementPostNotFoundError) {
      return res.status(404).json({ message: 'Post not found' });
    }
    logger.error('Error liking post', error);
    res.status(500).json({ message: 'Error liking post' });
  }
};

export const unlikePost = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const postId = await engagementTargetId(req.params.id as string);
    if (!(await canRequestReadPost(req, postId))) throw new EngagementPostNotFoundError(postId);
    const result = await unlikePostCommand({ userId, postId });

    if (result.changed) {
      emitPostEngagement({
        event: POST_ENGAGEMENT_EVENTS.UNLIKED,
        postId,
        ...(result.post.oxyUserId ? { authorOxyUserId: result.post.oxyUserId } : {}),
        imported: Boolean(result.post.federationActivityId),
        counts: { likes: result.post.statsLikesCount },
        actorId: userId,
      });
    }

    res.json({
      message: result.changed ? 'Post unliked successfully' : 'No like to remove',
      ...(await visibleLikesCount(postId, result.post)),
      liked: false,
    });
  } catch (error) {
    if (error instanceof EngagementPostNotFoundError) {
      return res.status(404).json({ message: 'Post not found' });
    }
    logger.error('Error unliking post', error);
    res.status(500).json({ message: 'Error unliking post' });
  }
};
