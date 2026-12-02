import { loadPostSafetyDecisions } from '../services/posts/access/postSafetyAccess';
import { postEditWindowMinutes } from '../services/posts/access/postEditWindow';
import { requireMentionScheduling } from '../services/accounts/mentionPlusFeatures';
import { respondWithApiError } from '../utils/error';
import {
  requesterPublicationPolicy,
  PostPublicationPolicyError,
} from '../services/posts/access/postPublicationPolicy';
import { safetyRequesterFor } from '../utils/safetyRequester';
import type { Response } from 'express';
import { eq } from 'drizzle-orm';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import type { PostContent, PostEditSource } from '@mention/shared-types/post';
import { mentionTextsFromContent } from '@mention/shared-types/mentions';
import { reconcileMentionIdsForPost } from '../utils/textProcessing';
import { posts } from '../db/schema/posts';
import { findPostRecords, CHRONO_DESC } from '../db/posts/postRepository';
import { authorVariants } from '../services/posts/postVariants';
import { resolveKnownUsers } from '../utils/knownUsers';
import { logger } from '../utils/logger';
import { callerAccountAccess } from '../utils/oxyHelpers';
import { postManagementRefusal } from '../services/posts/access/postManagementAccess';
import { resolveAccountKind } from '../services/accounts/publishAsAccount';

/**
 * Return the owner's raw author source for editing.
 *
 * Public/hydrated post DTOs intentionally replace mention placeholders with
 * Markdown links and may select a reader-language rendition. Reversing that DTO
 * would have to guess both ids and the primary body. This owner-only endpoint
 * instead returns the persisted author variants and an exact mention allowlist.
 *
 * ## Two things the Postgres port removed
 *
 * **There is no id-shape guard.** The id column is `text`: a uuid v7 matches its row, a
 * pre-cutover ObjectId hex matches its row, and an id that is neither matches
 * nothing — which is already the 404 the guard was standing in for. Keeping it
 * would 404 every post created after the cutover.
 *
 * **The legacy top-level `content.text` fallback is gone.** It read a field the
 * stored shape has not had since renditions became the only home of the body;
 * `StoredPostContent` does not declare it, and the column does not exist. A post
 * with no author variant now correctly reports an empty body rather than reading
 * a field that cannot be there.
 */
export const getPostEditSource = async (
  req: AuthRequest,
  res: Response,
): Promise<Response | void> => {
  const userId = req.user?.id;
  if (!userId) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  const postId = String(req.params.id);

  try {
    // By id then authorized, matching `updatePost` — this endpoint loads the post
    // INTO the composer, so narrowing the read by `oxy_user_id = userId` while
    // the edit route accepts a channel's writer would let the edit succeed
    // against a post the composer could never open.
    //
    // The endpoint does not become an existence oracle by losing the narrowing:
    // `postManagementRefusal` below answers 404 for a post the caller may not
    // touch, so "not yours" and "does not exist" stay the same reply.
    const [post] = await findPostRecords(eq(posts.id, postId), {
      orderBy: CHRONO_DESC,
      limit: 1,
    });
    if (!post) {
      return res.status(404).json({ message: 'Post not found' });
    }
    const refusal = await postManagementRefusal({
      post,
      callerId: userId,
      accountAccess: callerAccountAccess(req),
    });
    if (refusal) {
      return res.status(refusal.status).json({ message: refusal.message });
    }
    if (post.status === 'scheduled') await requireMentionScheduling(req);

    const requester = safetyRequesterFor(req);
    const policy = await requesterPublicationPolicy(requester);
    if (!policy.collaborationAllowed && post.oxyUserId !== userId)
      return res.status(403).json({
        code: 'PUBLICATION_UNAVAILABLE',
        message: 'Collaboration is unavailable for this account',
      });
    const decisions = await loadPostSafetyDecisions(
      [post],
      requester,
      new Map([
        [
          post.id,
          {
            applicationAudienceAllowed: true,
            applicationResourceGrant: true,
            operation: post.oxyUserId === userId ? 'manage_own' : 'read',
          },
        ],
      ]),
    );
    if (!decisions.get(post.id)?.allowed)
      return res.status(403).json({
        code: 'CONTENT_UNAVAILABLE',
        message: 'This content is unavailable for this account',
      });

    const authorKind = await resolveAccountKind(post.oxyUserId);

    const variants = authorVariants(post.content);
    const content: PostContent = {
      commerce: post.content.commerce,
      text: variants[0]?.text ?? '',
      ...(variants.length > 0 ? { variants } : {}),
      ...(post.content.media ? { media: post.content.media } : {}),
    };
    const mentions = reconcileMentionIdsForPost(mentionTextsFromContent(content), post.mentions);

    // The stable ids and placeholders are sufficient to preserve the edit; the
    // identities only improve display, so the lookup never rejects and an
    // Oxy/Redis outage leaves `mentionUsers` empty rather than the source unreadable.
    const mentionUsersById = await resolveKnownUsers(mentions);
    const mentionUsers = mentions.flatMap((id) => mentionUsersById.get(id) ?? []);

    const response: PostEditSource = {
      id: post.id,
      content,
      mentions,
      mentionUsers,
      ...(post.authorship.length > 0 ? { authorship: post.authorship } : {}),
      ...(post.parentPostId ? { parentPostId: post.parentPostId } : {}),
      // The composer needs the publication state to know whether the 30-minute
      // edit window applies at all, and the time so it can restore the schedule
      // instead of silently dropping it when the author saves. `status` is
      // `NOT NULL` here, so it is always sent rather than conditionally.
      status: post.status,
      ...(post.scheduledFor ? { scheduledFor: post.scheduledFor.toISOString() } : {}),
      // The other half of the same question. A channel post has no window and
      // records a correction instead, and the composer must say so rather than
      // promising a deadline that does not bind it — so the kind rides on the
      // request the composer already makes, resolved through the same cached
      // identity read `updatePost` decides the rule from.
      //
      // Omitted when the author does not resolve, which is the case the server
      // answers by APPLYING the window: absent therefore means "assume the
      // window", and the client needs no separate outage branch.
      ...(authorKind ? { authorKind } : {}),
      ...(post.status === 'published' && authorKind !== 'channel'
        ? { editWindowMinutes: await postEditWindowMinutes(req) }
        : {}),
    };
    return res.json(response);
  } catch (error) {
    if (respondWithApiError(res, error)) return;
    if (error instanceof PostPublicationPolicyError)
      return res
        .status(error.status)
        .json({ code: 'PUBLICATION_UNAVAILABLE', message: error.message });
    logger.error('Error fetching post edit source', { postId, error });
    return res.status(500).json({ message: 'Error fetching post edit source' });
  }
};
