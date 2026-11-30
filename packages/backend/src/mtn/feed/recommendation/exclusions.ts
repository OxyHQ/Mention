/**
 * What a recommendation page must not bring back after the screen has run: a post
 * the slicer fetches as thread context, and a post a ranked session still holds
 * from before a ruling. The same exclusions the pool is held to, on the same
 * surfaces and never about an author the reader chose. Every other surface shows
 * whole threads.
 */

import { ruledPostIds } from '../../../services/quality/consume/evidence';
import type { CandidatePost, FeedDefinition, FeedEngineContext } from '../engine/types';
import { screensRecommendations } from './policy';
import { isViewerChoiceUnknown, viewerChoicePredicate } from './viewerChoice';

export type PostExclusion = (post: CandidatePost) => boolean;

/** `undefined` when nothing is excluded. Never rejects. */
export async function recommendationExclusion(
  definition: FeedDefinition,
  ctx: FeedEngineContext,
): Promise<PostExclusion | undefined> {
  if (!screensRecommendations(definition) || isViewerChoiceUnknown(ctx)) return undefined;
  const ruled = await ruledPostIds();
  if (ruled.size === 0) return undefined;
  const chosen = viewerChoicePredicate(ctx);
  return (post) =>
    !chosen(post) && (ruled.has(post.id) || Boolean(post.boostOf && ruled.has(post.boostOf)));
}
