/**
 * Screen a batch of recommendation candidates against the shape rules, before the
 * engine spends a pool slot or a page position on any of them — which is what
 * makes a rejection backfill instead of shortening the page.
 *
 * FAIL-OPEN, like every discovery refinement here: evidence that cannot be read,
 * or is not ready within the page's deadline, removes nothing, and is counted.
 * Not knowing is never a verdict.
 */

import { MtnConfig } from '@mention/shared-types';
import { logger } from '../../../utils/logger';
import { recordRecommendationScreenUnavailable } from '../feedMetrics';
import type { CandidatePost, FeedEngineContext } from '../engine/types';
import {
  isImageFarmHistory,
  loadAuthorImageHistories,
  type AuthorImageHistory,
} from './authorImageHistory';
import { loadPostShapes } from './postEvidence';
import { hasBrokenBody, isHashtagStuffed, isShortCaptionImage, type PostShape } from './postShape';
import { isViewerChoiceUnknown, viewerChoicePredicate } from './viewerChoice';

export type RecommendationRejection = 'broken_body' | 'hashtag_stuffing' | 'image_farm';

export interface RecommendationScreen {
  rejected: ReadonlyMap<string, RecommendationRejection>;
  /** The primary body of each screened SHELL, which page variety compares. */
  bodies: ReadonlyMap<string, string>;
}

export const EMPTY_SCREEN: RecommendationScreen = { rejected: new Map(), bodies: new Map() };

class ScreenDeadlineError extends Error {}

/** The work goes on past the deadline, so a slow history read still fills the cache. */
async function before<T>(deadlineAt: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ScreenDeadlineError('Recommendation screen deadline exceeded')),
          Math.max(0, deadlineAt - Date.now()),
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function unavailable(stage: 'posts' | 'history', descriptor: string, error: unknown): void {
  const reason = error instanceof ScreenDeadlineError ? `${stage}_deadline` : `${stage}_error`;
  recordRecommendationScreenUnavailable(reason, descriptor);
  logger.warn('[FeedEngine] Recommendation screen unavailable; candidates kept', {
    descriptor,
    reason,
    error: error instanceof Error ? error.message : String(error),
  });
}

export async function screenRecommendations(
  candidates: readonly CandidatePost[],
  ctx: FeedEngineContext,
  descriptor: string,
): Promise<RecommendationScreen> {
  if (isViewerChoiceUnknown(ctx)) {
    recordRecommendationScreenUnavailable('social_graph', descriptor);
    return EMPTY_SCREEN;
  }
  const chosen = viewerChoicePredicate(ctx);
  const strangers = [
    ...new Map(
      candidates.filter((post) => !chosen(post)).map((post) => [post.id, post] as const),
    ).values(),
  ];
  if (strangers.length === 0) return EMPTY_SCREEN;

  const deadlineAt = Date.now() + MtnConfig.feed.recommendationQuality.screenDeadlineMs;
  let shapes: Map<string, PostShape>;
  try {
    shapes = await before(deadlineAt, loadPostShapes(strangers));
  } catch (error) {
    unavailable('posts', descriptor, error);
    return EMPTY_SCREEN;
  }

  const rejected = new Map<string, RecommendationRejection>();
  const bodies = new Map<string, string>();
  const imagesByAuthor = new Map<string, string[]>();
  for (const post of strangers) {
    const shape = shapes.get(post.id);
    if (!shape) continue;
    if (post._unassembled) bodies.set(post.id, shape.body);
    if (hasBrokenBody(shape.body)) rejected.set(post.id, 'broken_body');
    else if (isHashtagStuffed(shape.body)) rejected.set(post.id, 'hashtag_stuffing');
    else if (post.oxyUserId && isShortCaptionImage(shape)) {
      const ids = imagesByAuthor.get(post.oxyUserId);
      if (ids) ids.push(post.id);
      else imagesByAuthor.set(post.oxyUserId, [post.id]);
    }
  }

  if (imagesByAuthor.size > 0) {
    // Filled as batches arrive, so a deadline judges whoever is already known.
    const histories = new Map<string, AuthorImageHistory>();
    try {
      await before(deadlineAt, loadAuthorImageHistories([...imagesByAuthor.keys()], histories));
    } catch (error) {
      unavailable('history', descriptor, error);
    }
    for (const [authorId, ids] of imagesByAuthor) {
      if (!isImageFarmHistory(histories.get(authorId))) continue;
      for (const id of ids) rejected.set(id, 'image_farm');
    }
  }

  return { rejected, bodies };
}
