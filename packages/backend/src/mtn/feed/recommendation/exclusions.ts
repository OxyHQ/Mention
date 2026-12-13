/**
 * What a recommendation page must not show, beyond what the screen left out: a
 * post the slicer fetches as thread context, and a post a ranked session still
 * holds from before a ruling or the reader's "less like this". The same
 * exclusions the pool is held to, on the same surfaces; a ruling never about an
 * author the reader chose. Every other surface shows whole threads.
 */

import { ruledPostIds } from '../../../services/quality/consume/evidence';
import type { CandidatePost, FeedDefinition, FeedEngineContext } from '../engine/types';
import { screensRecommendations } from './policy';
import { isViewerChoiceUnknown, viewerChoicePredicate } from './viewerChoice';
import { NO_PREFERENCE, viewerPreferenceFor } from './viewerPreference';

export type PostExclusion = (post: CandidatePost) => boolean;

/** `undefined` when nothing is excluded. Never rejects. */
export async function recommendationExclusion(
  definition: FeedDefinition,
  ctx: FeedEngineContext,
): Promise<PostExclusion | undefined> {
  if (isViewerChoiceUnknown(ctx)) return undefined;
  if (!screensRecommendations(definition)) return ctx.readerInterests?.excludes;
  const [ruled, preference] = await Promise.all([
    ruledPostIds(),
    viewerPreferenceFor(definition, ctx),
  ]);
  if (ruled.size === 0 && preference === NO_PREFERENCE) return ctx.readerInterests?.excludes;
  const chosen = viewerChoicePredicate(ctx);
  return (post) =>
    preference.excludes(post) ||
    !!ctx.readerInterests?.excludes(post) ||
    (!chosen(post) && (ruled.has(post.id) || Boolean(post.boostOf && ruled.has(post.boostOf))));
}
