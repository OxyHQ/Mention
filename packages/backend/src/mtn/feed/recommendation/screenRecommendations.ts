/**
 * Screen a batch of recommendation candidates with the quality judge
 * (`services/quality/judge.ts`), before the engine spends a pool slot or a page
 * position on any of them — which is what makes a rejection backfill instead of
 * shortening the page.
 *
 * FAIL-OPEN, like every discovery refinement here: evidence that cannot be read,
 * or is not ready within the page's deadline, removes nothing, and is counted.
 * Not knowing is never a verdict.
 */

import { MtnConfig } from '@mention/shared-types';
import type { AuthorImageHistory } from '../../../services/quality/imageHistory';
import { judgePost, type JunkReason } from '../../../services/quality/judge';
import { isShortCaptionImage, type PostShape } from '../../../services/quality/postShape';
import { loadAuthorImageHistories } from '../../../services/quality/store/accountHistory';
import {
  observePostVerdicts,
  type RuleObservation,
} from '../../../services/quality/store/postVerdictStore';
import { describeQueryError } from '../../../utils/describeQueryError';
import { logger } from '../../../utils/logger';
import { recordRecommendationScreenUnavailable } from '../feedMetrics';
import type { CandidatePost, FeedEngineContext } from '../engine/types';
import { loadPostShapes } from './postEvidence';
import { isViewerChoiceUnknown, viewerChoicePredicate } from './viewerChoice';

export interface RecommendationScreen {
  /** Why each rejected candidate was: the judge's first reason. */
  rejected: ReadonlyMap<string, JunkReason>;
  /** The primary body of each screened SHELL, which page variety compares. */
  bodies: ReadonlyMap<string, string>;
}

export const EMPTY_SCREEN: RecommendationScreen = { rejected: new Map(), bodies: new Map() };

/** The judge's rules this screen holds the evidence for: a post's shape and its author's history. */
const SCREEN_RULES: readonly JunkReason[] = ['broken_body', 'hashtag_stuffing', 'image_farm'];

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
    ...describeQueryError(error),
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

  // The screen supplies the judge with shapes and account histories only, so its
  // spam and empty-post rules, whose evidence it lacks, never fire here.
  const rejected = new Map<string, JunkReason>();
  const reject = (id: string, shape: PostShape, history?: AuthorImageHistory): boolean => {
    const [reason] = judgePost(shape, { imageHistory: history }).reasons;
    if (reason) rejected.set(id, reason);
    return reason !== undefined;
  };
  // Posts every screen rule had its evidence for: what is worth recording.
  const observations = new Map<string, RuleObservation>();
  const observe = (id: string) =>
    observations.set(id, { applied: SCREEN_RULES, broke: rejected.get(id) });
  const bodies = new Map<string, string>();
  const imagesByAuthor = new Map<string, Array<readonly [string, PostShape]>>();
  for (const post of strangers) {
    const shape = shapes.get(post.id);
    if (!shape) continue;
    if (post._unassembled) bodies.set(post.id, shape.body);
    if (reject(post.id, shape) || !isShortCaptionImage(shape)) {
      observe(post.id);
      continue;
    }
    // History is read only for the authors whose verdict it can change.
    if (post.oxyUserId) {
      const images = imagesByAuthor.get(post.oxyUserId);
      if (images) images.push([post.id, shape]);
      else imagesByAuthor.set(post.oxyUserId, [[post.id, shape]]);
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
    for (const [authorId, images] of imagesByAuthor) {
      const history = histories.get(authorId);
      for (const [id, shape] of images) {
        reject(id, shape, history);
        // An author nobody could read is unknown, not passed.
        if (history) observe(id);
      }
    }
  }

  observePostVerdicts(observations);
  return { rejected, bodies };
}
