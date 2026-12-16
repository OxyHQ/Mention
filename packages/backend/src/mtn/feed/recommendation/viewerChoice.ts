/**
 * Whether the reader CHOSE a post's author. Recommendation rules judge strangers;
 * what a reader follows, subscribes to, wrote or demonstrably engages with is
 * theirs to see.
 */

import { MtnConfig } from '@mention/shared-types';
import type { CandidatePost, FeedEngineContext } from '../engine/types';

/**
 * Whether a learned `preferredAuthors` entry records real engagement. A view
 * leaves an entry of weight 0, which is exposure rather than a relationship.
 */
export function isAffinityRelationship(preference: { weight?: number }): boolean {
  return (preference.weight ?? 0) >= MtnConfig.feed.candidateSources.minAffinityAuthorWeight;
}

/**
 * A signed-in reader whose follow list could not be read: their choices are
 * unknown, and treating the authors they follow as strangers would hide what they
 * asked for. The rules abstain for that request.
 */
export function isViewerChoiceUnknown(ctx: FeedEngineContext): boolean {
  return Boolean(ctx.currentUserId && ctx.socialGraphUnavailable);
}

/**
 * Build the predicate once per request: the author sets can run to thousands and
 * it is asked per candidate. Nobody is chosen for an anonymous reader.
 */
export function viewerChoicePredicate(ctx: FeedEngineContext): (post: CandidatePost) => boolean {
  return chosenAmong(
    ctx,
    (ctx.userBehavior?.preferredAuthors ?? [])
      .filter(isAffinityRelationship)
      .map((preference) => preference.authorId),
  );
}

/**
 * Only what the reader chose by saying so: follows, subscriptions, lists,
 * communities and their own posts. A relationship merely learned from what they
 * did gives way to their saying they want less (`viewerPreference.ts`).
 */
export function explicitChoicePredicate(ctx: FeedEngineContext) {
  return chosenAmong(ctx, []);
}

function chosenAmong(
  ctx: FeedEngineContext,
  learnedAuthorIds: readonly string[],
): (
  post: Pick<CandidatePost, 'oxyUserId'> &
    Partial<Pick<CandidatePost, 'communityOxyUserId' | 'authorship'>>,
) => boolean {
  const viewerId = ctx.currentUserId;
  if (!viewerId) return () => false;

  const authors = new Set<string>([
    viewerId,
    ...(ctx.followingIds ?? []),
    ...(ctx.subscribedListMemberIds ?? []),
    ...(ctx.activitySubscribedAuthorIds ?? []),
    ...learnedAuthorIds,
  ]);
  const communities = new Set(ctx.followedCommunityIds ?? []);

  return (post) =>
    (!!post.oxyUserId && authors.has(post.oxyUserId)) ||
    (!!post.communityOxyUserId && communities.has(post.communityOxyUserId)) ||
    (post.authorship ?? []).some(
      (entry) => entry.status === 'accepted' && authors.has(entry.oxyUserId),
    );
}
