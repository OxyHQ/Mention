import { readTopics } from './interests';
/**
 * Which pages the recommendation rules apply to, and how a candidate is read for
 * page variety. The engine asks here; the rules themselves live beside it.
 */

import {
  isRecommendationFeedSource,
  MtnConfig,
  parseFeedDescriptor,
  type FeedDescriptor,
} from '@mention/shared-types';
import { config } from '../../../config';
import { varietyTopic } from '../../../services/moderation/contentClassification/topicHierarchy';
import { getPrimaryVariant } from '../../../services/posts/postVariants';
import { getStoryIndex, storyOf } from '../../../services/trending/storyIndex';
import type { CandidatePost, FeedDefinition, FeedEngineContext } from '../engine/types';
import type { VarietyUnit } from './pageVariety';
import { isViewerChoiceUnknown } from './viewerChoice';

/** Whether this definition's candidates are screened (see `FeedExecution.recommendation`). */
export function screensRecommendations(definition: FeedDefinition): boolean {
  return (
    MtnConfig.feed.recommendationQuality.enabled &&
    definition.execution?.recommendation !== undefined
  );
}

/** Shared eligibility for both session-wide and per-page variety. */
export function canVaryRecommendations(
  definition: FeedDefinition,
  ctx: FeedEngineContext,
): boolean {
  return (
    screensRecommendations(definition) &&
    MtnConfig.feed.recommendationQuality.pageVariety.enabled &&
    !isViewerChoiceUnknown(ctx)
  );
}

/**
 * Whether this page is a page of strangers that variety applies to: any page for
 * a signed-out reader, a popular-fallback page, and every page of a surface that
 * is discovery through and through.
 */
export function isVariedPage(
  definition: FeedDefinition,
  ctx: FeedEngineContext,
  popularPage: boolean,
): boolean {
  if (!canVaryRecommendations(definition, ctx)) return false;
  return (
    popularPage ||
    !ctx.currentUserId ||
    definition.execution?.recommendation?.variedForEveryone === true
  );
}

/**
 * The variety facts of a unit made of `posts`, described by `anchor` (the ranked
 * post of a thread slice; the post itself on a flat page).
 */
export function varietyUnitOf(
  posts: readonly CandidatePost[],
  anchor: CandidatePost,
  chosen: (post: CandidatePost) => boolean,
): VarietyUnit {
  const authors = new Map<string, number>();
  for (const post of posts) {
    if (post.oxyUserId) authors.set(post.oxyUserId, (authors.get(post.oxyUserId) ?? 0) + 1);
  }
  const classification = anchor.postClassification;
  const exempt = chosen(anchor);
  // A signed-out or new reader has no interest weights to populate the
  // derived topics. The variety cap still needs the subject of a legacy post.
  const subjects = exempt ? classification?.topics : readTopics(anchor);
  const text = anchor._recommendationText ?? getPrimaryVariant(anchor.content ?? {})?.text ?? '';
  // Local stories can dominate before a global batch picks them up.
  // A repeated multiword name is a spacing hint, never a stored merge.
  const story =
    storyOf(classification?.trendTerms, getStoryIndex()) ??
    text
      .slice(0, 480)
      .match(/(?<![\p{L}@#])\p{Lu}\p{Ll}{2,} \p{Lu}\p{Ll}{3,}(?!\p{L})/u)?.[0]
      .toLowerCase();
  return {
    authors,
    text,
    story,
    topic: subjects?.includes('politics') ? 'politics' : varietyTopic(subjects),
    exempt,
  };
}

/**
 * The anonymous-cache namespace of `descriptor`: a recommendation page built
 * under other rules (or with them switched off) is never served under these.
 */
export function recommendationCacheNamespace(descriptor: FeedDescriptor, base: string): string {
  // The rules shape these feeds' anonymous pages, so their cache follows the rules.
  if (!isRecommendationFeedSource(parseFeedDescriptor(descriptor).source)) return base;
  const { enabled, revision } = MtnConfig.feed.recommendationQuality;
  if (!enabled) return `${base}:reco-off`;
  // A page that consulted the stored evidence is not one that did not.
  const signals =
    config.quality.signals === 'enforce'
      ? `:signals-v${MtnConfig.feed.qualitySignals.revision}`
      : '';
  return `${base}:reco-v${revision}${signals}`;
}

/**
 * Where the page built under the PREVIOUS rules is kept, for the one feed whose
 * kept page must outlive a rule change: a cold Explore build can outlast the
 * app's request timeout on a starved database (`anonKeepSecondsFor`), so its old
 * first page stands in until a page under the current rules exists. Revision 1
 * follows the namespace that had no suffix.
 */
export function previousRecommendationCacheNamespace(
  descriptor: FeedDescriptor,
  base: string,
): string | undefined {
  if (parseFeedDescriptor(descriptor).source !== 'explore') return undefined;
  const { enabled, revision } = MtnConfig.feed.recommendationQuality;
  // Switching the evidence on is a rule change: the page without it stands in.
  if (enabled && config.quality.signals === 'enforce') return `${base}:reco-v${revision}`;
  const previous = enabled ? revision - 1 : revision;
  return previous > 0 ? `${base}:reco-v${previous}` : base;
}
