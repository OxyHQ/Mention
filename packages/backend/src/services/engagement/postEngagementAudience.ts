import type { PostRecord } from '../../db/posts/postRecord';
import { loadPostRecord } from '../../db/posts/postRepository';
import { UserPrivacyManager } from '../../mtn/UserPrivacyManager';
import { postHydrationService, type HydrationOptions } from '../posts/PostHydrationService';

type EngagementRequester = Pick<HydrationOptions, 'viewerId' | 'oxyClient'> &
  Required<Pick<HydrationOptions, 'catalogReader'>> &
  Required<Pick<HydrationOptions, 'safetyRequester'>>;

export interface PostEngagementAudience {
  post: PostRecord;
  /** The accounts this viewer's lists of the post leave out. */
  excluded: Set<string>;
}

/** Authorize the subject before disclosing activity; reuse privacy for actor exclusions. */
export async function loadPostEngagementAudience(
  postId: string,
  requester: EngagementRequester,
): Promise<PostEngagementAudience | null> {
  const { viewerId, oxyClient } = requester;
  const [post, privacy] = await Promise.all([
    loadPostRecord(postId),
    viewerId
      ? UserPrivacyManager.loadPrivacyState(viewerId, { oxyClient, includeRestricted: true })
      : undefined,
  ]);
  if (!post || (post.oxyUserId && privacy?.excludedUserIds.has(post.oxyUserId))) return null;
  const [visible] = await postHydrationService.hydratePosts([post], {
    ...requester,
    maxDepth: 0,
    viewerPrivacy: privacy
      ? { blockedIds: [...privacy.blockedUserIds], restrictedIds: [...privacy.restrictedUserIds] }
      : undefined,
  });
  return visible ? { post, excluded: privacy?.excludedUserIds ?? new Set() } : null;
}
