/**
 * Apply the weight the recommendation screen gave a stranger's post to the score
 * it is ordered by. Only where the engine orders the pool itself: a ranked page,
 * and the ranked session. A source that pages on its own score (pre-scored,
 * stateless) and the popular fallback keep their order, because their cursor is
 * that score and rescaling it would repeat or skip posts.
 */

import type { CandidatePost } from '../engine/types';

/** Once per post per request: the score is changed in place. */
export function applyQualityWeight<T extends CandidatePost>(post: T): T {
  if (post._qualityWeight !== undefined && typeof post.finalScore === 'number') {
    post.finalScore *= post._qualityWeight;
  }
  return post;
}
