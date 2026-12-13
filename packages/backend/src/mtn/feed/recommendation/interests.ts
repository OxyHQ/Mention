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

/** Rerank the session's pending pool. Keep stored scores and source cursors
 * unchanged so a reader can still reach every deferred post. */
export function presetWeight(id: string, ctx: FeedEngineContext): (post: CandidatePost) => number {
  const now = ctx.rankingAsOf ?? Date.now();
  if (id === 'for_you' && ctx.currentUserId) return interestWeight(ctx);
  if (id === 'explore') {
    // Surface authors beyond the graph and give less widely distributed
    // posts a chance alongside the source's engagement leaders.
    return (post) => {
      const known = post.oxyUserId && ctx.followingIdSet?.has(post.oxyUserId);
      const reach =
        Math.max(0, post.stats?.likesCount ?? 0) + Math.max(0, post.stats?.boostsCount ?? 0);
      return (known ? 0.8 : 1) * (1 + 0.4 / (1 + reach / 50));
    };
  }
  if (id !== 'for_you' && id !== 'trending') return () => 1;
  return (post) => {
    const time = post.createdAt instanceof Date ? post.createdAt.getTime() : Number.NaN;
    if (!Number.isFinite(time)) return 1;
    const hours = Math.max(0, (now - time) / 3600000);
    if (id === 'for_you') return 1 + 0.6 * 0.5 ** (hours / 8);
    // Temper bursts in the first two hours. Lifetime views alone never
    // qualify a post as rising.
    const reactions =
      Math.max(0, post.stats?.likesCount ?? 0) +
      Math.max(0, post.stats?.commentsCount ?? 0) +
      Math.max(0, post.stats?.boostsCount ?? 0);
    const pace = reactions / (hours + 2);
    return 1 + 0.5 * (pace / (10 + pace));
  };
}
