import type { CandidatePost, FeedEngineContext } from '../engine/types';

// A reader's relationship to an author, never a subject to classify or search for.
const FRIENDS_AND_FAMILY = 'friends-and-family';

export function selectedTopics(ctx: FeedEngineContext): string[] {
  const hidden = new Set(ctx.userBehavior?.hiddenTopics?.map((t) => t.toLowerCase()));
  return (ctx.interestTags ?? []).filter((tag) => tag !== FRIENDS_AND_FAMILY && !hidden.has(tag));
}

/** Soft boosts leave the other For You sources, safety checks and variety limits intact. */
export function interestWeight(ctx: FeedEngineContext): (post: CandidatePost) => number {
  if (!ctx.currentUserId || !ctx.interestTags?.length) return () => 1;
  const topics = new Set(selectedTopics(ctx));
  const following = new Set(
    !ctx.socialGraphUnavailable && ctx.interestTags.includes(FRIENDS_AND_FAMILY)
      ? ctx.followingIds
      : [],
  );
  return (post) => {
    if (
      (post.oxyUserId && following.has(post.oxyUserId)) ||
      post.authorship?.some((a) => a.status === 'accepted' && following.has(a.oxyUserId))
    )
      return 1.5;
    return post.postClassification?.topics?.some((topic) => topics.has(topic)) ? 1.25 : 1;
  };
}
