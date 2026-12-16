/**
 * Screen a batch of recommendation candidates with the quality judge
 * (`services/quality/judge.ts`), before the engine spends a pool slot or a page
 * position on any of them — which is what makes a rejection backfill instead of
 * shortening the page.
 *
 * FAIL-OPEN, like every discovery refinement here: evidence that cannot be read,
 * or is not ready within the page's deadline, removes nothing, and is counted.
 * Not knowing is never a verdict.
 *
 * Behind `QUALITY_SIGNALS` the screen also consults the stored evidence
 * (`services/quality/standing.ts`): it removes what a jury or a model holds as
 * junk, keeps what they cleared, and ranks the posts of an account with a poor
 * record lower. Like the rules, all of it is about strangers alone.
 */

import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import {
  loadQualityEvidence,
  type QualityEvidence,
} from '../../../services/quality/consume/evidence';
import { recordSignalEffects, type SignalEffect } from '../../../services/quality/consume/metrics';
import type { AuthorImageHistory } from '../../../services/quality/imageHistory';
import { judgePost, type JunkReason } from '../../../services/quality/judge';
import { isShortCaptionImage, type PostShape } from '../../../services/quality/postShape';
import { accountWeight, overrulingOf, storedRuleReason } from '../../../services/quality/standing';
import {
  noisyRecommendation,
  textWeight,
  textHistoryWeight,
} from '../../../services/quality/textQuality';
import {
  cachedTextWeight,
  loadAuthorImageHistories,
} from '../../../services/quality/store/accountHistory';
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

/** A rule of the judge, or the stored ruling or verdict that outranks them. */
export type ScreenReason = JunkReason | 'jury' | 'vision' | 'noise';

export interface RecommendationScreen {
  /** Why each rejected candidate was: the judge's first reason, `jury` or `vision`. */
  rejected: ReadonlyMap<string, ScreenReason>;
  /** The primary body of each screened SHELL, which page variety compares. */
  bodies: ReadonlyMap<string, string>;
  /** The rank multiplier of each candidate that is to rank lower, in (0, 1). */
  weights: ReadonlyMap<string, number>;
}

export const EMPTY_SCREEN: RecommendationScreen = {
  rejected: new Map(),
  bodies: new Map(),
  weights: new Map(),
};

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

function unavailable(
  stage: 'posts' | 'history' | 'signals',
  descriptor: string,
  error: unknown,
): void {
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
  primary?: Promise<ReadonlyMap<string, string>>,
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
  const learned = ctx.readerInterests
    ? candidates.filter(
        (post) => post._unassembled && chosen(post) && !ctx.readerInterests?.chosen(post),
      )
    : [];
  if (!strangers.length && !learned.length) return EMPTY_SCREEN;

  const deadlineAt = Date.now() + MtnConfig.feed.recommendationQuality.screenDeadlineMs;
  const mode = config.quality.signals;
  // Read beside the shapes; it never rejects, so it can be left unawaited.
  const stored =
    mode === 'off' || !strangers.length
      ? undefined
      : loadQualityEvidence('recommendation', {
          postIds: strangers.map((post) => post.id),
          authorIds: [
            ...new Set(strangers.flatMap((post) => (post.oxyUserId ? [post.oxyUserId] : []))),
          ],
        });
  let shapes: Map<string, PostShape>;
  try {
    shapes = await before(
      deadlineAt,
      loadPostShapes(learned.length ? [...strangers, ...learned] : strangers, primary),
    );
  } catch (error) {
    unavailable('posts', descriptor, error);
    return EMPTY_SCREEN;
  }

  // The screen supplies the judge with shapes and account histories only, so its
  // spam and empty-post rules, whose evidence it lacks, never fire here.
  const rejected = new Map<string, ScreenReason>();
  /** Images whose author's history is unknown: the rules could not finish. */
  const undecided = new Set<string>();
  const reject = (
    id: string,
    shape: PostShape,
    history?: AuthorImageHistory,
  ): JunkReason | undefined => {
    const [reason] = judgePost(shape, { imageHistory: history }).reasons;
    if (reason) rejected.set(id, reason);
    return reason;
  };
  // Posts every screen rule had its evidence for: what is worth recording.
  const observations = new Map<string, RuleObservation>();
  const observe = (id: string, broke?: JunkReason) =>
    observations.set(id, { applied: SCREEN_RULES, broke });
  const bodies = new Map<string, string>();
  for (const post of learned) {
    const shape = shapes.get(post.id);
    if (shape) bodies.set(post.id, shape.body);
  }
  const weights = new Map<string, number>();
  const checkText = new Set<string>();
  const imagesByAuthor = new Map<string, Array<readonly [string, PostShape]>>();
  for (const post of strangers) {
    const shape = shapes.get(post.id);
    if (!shape) continue;
    if (post._unassembled) bodies.set(post.id, shape.body);
    const broke = reject(post.id, shape);
    if (!broke && !post.boostOf && !post.isReply && !post.quoteOf) {
      if (noisyRecommendation(shape)) {
        rejected.set(post.id, 'noise');
        continue;
      }
      const multiplier = textWeight(shape);
      if (multiplier < 1) {
        weights.set(post.id, multiplier);
        if (post.oxyUserId && checkText.size < 5) checkText.add(post.oxyUserId);
      }
    }
    if (broke || !isShortCaptionImage(shape)) {
      observe(post.id, broke);
      continue;
    }
    // History is read only for the authors whose verdict it can change.
    if (post.oxyUserId) {
      const images = imagesByAuthor.get(post.oxyUserId);
      if (images) images.push([post.id, shape]);
      else imagesByAuthor.set(post.oxyUserId, [[post.id, shape]]);
    }
  }

  // Read only for concrete signals. Existing image checks go first. Both
  // share one indexed batch, cache, in-flight deduplication and deadline.
  const histories = new Map<string, AuthorImageHistory>();
  if (imagesByAuthor.size > 0 || checkText.size > 0) {
    try {
      await before(
        deadlineAt,
        loadAuthorImageHistories([...imagesByAuthor.keys(), ...checkText], histories),
      );
    } catch (error) {
      unavailable('history', descriptor, error);
    }
    for (const [authorId, images] of imagesByAuthor) {
      const history = histories.get(authorId);
      for (const [id, shape] of images) {
        const broke = reject(id, shape, history);
        // An author nobody could read is unknown, not passed.
        if (history) observe(id, broke);
        else undecided.add(id);
      }
    }
  }

  for (const post of strangers) {
    if (!post.oxyUserId || post.boostOf || post.isReply || post.quoteOf || rejected.has(post.id))
      continue;
    const history = histories.get(post.oxyUserId);
    const standing = history ? textHistoryWeight(history) : cachedTextWeight(post.oxyUserId);
    if (standing < 1) weights.set(post.id, standing * (weights.get(post.id) ?? 1));
  }

  // What the rules said, before any stored evidence overrules them.
  observePostVerdicts(observations);
  if (!stored) return { rejected, bodies, weights };

  let evidence: QualityEvidence | undefined;
  try {
    evidence = await before(deadlineAt, stored);
  } catch (error) {
    unavailable('signals', descriptor, error);
  }
  if (!evidence) return { rejected, bodies, weights };

  const consulted = consultEvidence(strangers, rejected, undecided, evidence);
  recordSignalEffects('recommendation', mode, consulted.effects);
  if (mode !== 'enforce') return { rejected, bodies, weights };
  // The stronger adjustment wins. A stored decision clearing a post
  // overrides heuristics about its text.
  for (const id of consulted.cleared) weights.delete(id);
  for (const [id, weight] of consulted.weights)
    weights.set(id, Math.min(weight, weights.get(id) ?? 1));
  return { rejected: consulted.rejected, bodies, weights };
}

/**
 * The screen with the stored evidence applied to what the rules said, and every
 * change it makes. A copy: the rules' answer is left as it was.
 */
function consultEvidence(
  strangers: readonly CandidatePost[],
  ruled: ReadonlyMap<string, ScreenReason>,
  undecided: ReadonlySet<string>,
  evidence: QualityEvidence,
) {
  const now = Date.now();
  const rejected = new Map(ruled);
  const weights = new Map<string, number>();
  const effects: SignalEffect[] = [];
  const cleared = new Set<string>();
  for (const post of strangers) {
    const verdicts = evidence.verdicts.get(post.id) ?? [];
    // A repost shows what it carries, so a ruling about that post covers it.
    const overruling =
      post.boostOf && evidence.jury.posts.has(post.boostOf)
        ? 'jury'
        : overrulingOf(post.id, verdicts, evidence.jury, now);
    if (overruling === 'jury' || overruling === 'vision') {
      if (!rejected.has(post.id)) {
        rejected.set(post.id, overruling);
        effects.push({ effect: 'reject', source: overruling });
      }
      continue;
    }
    if (overruling === 'cleared') {
      cleared.add(post.id);
      if (rejected.delete(post.id)) effects.push({ effect: 'keep', source: 'vision' });
    } else if (undecided.has(post.id) && !rejected.has(post.id)) {
      const held = SCREEN_RULES.find((rule) => rule === storedRuleReason(verdicts, now));
      if (held) {
        rejected.set(post.id, held);
        effects.push({ effect: 'reject', source: 'stored_rules' });
      }
    }
    if (rejected.has(post.id) || !post.oxyUserId) continue;
    const weight = accountWeight(
      evidence.notes.get(post.oxyUserId),
      evidence.jury.accounts.get(post.oxyUserId),
    );
    if (weight < 1) {
      weights.set(post.id, weight);
      effects.push({ effect: 'weigh', source: 'account' });
    }
  }
  return { rejected, weights, effects, cleared };
}
