/**
 * OPT-IN (Phase 2b) ranking signals.
 *
 * Each scorer below returns a MULTIPLIER and is DEFAULT-NEUTRAL — exactly 1.0
 * when its input data is absent or below its provenance bar. They are composed
 * by {@link composeOptInSignals} ONLY for the signals a feed definition enabled
 * (`ctx.enabledSignals`), so preset feeds (which enable none) are unaffected.
 * Config lives in `MtnConfig.ranking.optInSignals` — no magic numbers here.
 *
 * The composite is registered as the SINGLE opt-in registry entry (see
 * `registry.ts`): the pre-refactor score multiplied the opt-in product as ONE
 * factor at the tail (`finalScore = coreProduct × optInComposite`), and folding
 * these here — rather than as separate registry factors — keeps the score
 * bit-for-bit identical (IEEE-754 multiplication is not associative). This array
 * is also the extension point for future opt-in signals (Phase 4).
 */

import { MtnConfig } from '@mention/shared-types';
import { readableInViewerLanguages } from '../../../../mtn/feed/feedLanguage';
import {
  durationBandOf,
  type VideoDurationBand,
  type VideoRetentionPriors,
  type VideoRetentionStats,
} from '../../../watch/videoSignals';
import type { RankablePost, RankingUserBehavior, SignalContext } from '../signalContext';
import { carriesExcludedUserTopic } from '../../../topics/excludedUserTopics';
import { getCanonicalTopics, getClassifiedConstructiveness } from './classification';
import type { RankingSignal } from './types';

const R = MtnConfig.ranking;

/**
 * `mediaBoost` — favor posts that carry media (image / video / gif). Neutral
 * (1.0) for a text-only post; the configured boost when the post has at least
 * one media attachment (or is an image/video post by type).
 */
export function mediaBoost(post: RankablePost): number {
  const media = post?.content?.media;
  const hasMediaArray = Array.isArray(media) && media.length > 0;
  const type = typeof post?.type === 'string' ? post.type.toLowerCase() : '';
  const isMediaType = type === 'image' || type === 'video' || type === 'gif';
  return hasMediaArray || isMediaType ? R.optInSignals.mediaBoost.boost : 1.0;
}

/**
 * `positivity` — favor positive-sentiment posts. PROVENANCE-GATED: sentiment is
 * an AI Stage-B field, so it is only trusted when `status === 'classified'`.
 * Returns the configured boost for a classified `positive` post, `1.0`
 * otherwise (unclassified, or any non-positive sentiment).
 */
export function positivityBoost(post: RankablePost): number {
  const classification = post?.postClassification;
  if (!classification || classification.status !== 'classified') {
    return 1.0;
  }
  return classification.sentiment === 'positive' ? R.optInSignals.positivity.boost : 1.0;
}

/**
 * `conversational` — favor constructive / conversational posts. Prefers the
 * classified `constructiveness` score (provenance-gated, 0..1); when that is
 * absent it falls back to the reply ratio derived from `stats`
 * (comments / (comments + likes + boosts)). The multiplier is
 * `1 + signal * (maxBoost - 1)`, so a signal of 0 → neutral `1.0`, a signal of
 * 1 → `maxBoost`. Neutral when there is neither a constructiveness score nor
 * any engagement to derive a ratio from.
 */
export function conversationalBoost(post: RankablePost): number {
  const { maxBoost } = R.optInSignals.conversational;

  const constructiveness = getClassifiedConstructiveness(post);
  if (constructiveness !== null) {
    return 1 + constructiveness * (maxBoost - 1);
  }

  const stats = post?.stats || {};
  const comments = stats.commentsCount || 0;
  const denom = comments + (stats.likesCount || 0) + (stats.boostsCount || 0);
  if (denom <= 0) {
    return 1.0;
  }
  const replyRatio = comments / denom;
  return 1 + replyRatio * (maxBoost - 1);
}

/**
 * `coldStartBoost` — a small DISCOVERY lift for content that would otherwise
 * struggle to accrue engagement: brand-new posts (within the configured window)
 * OR posts from low-follower "cold-start" authors. Neutral (1.0) for an
 * established post whose author is well-followed (or whose follower count is
 * unknown), so it never penalizes.
 *
 * @param followerCount - the post author's follower count, or `undefined`.
 */
export function coldStartBoost(
  post: RankablePost,
  followerCount: number | undefined,
  rankingAsOf = Date.now(),
): number {
  const { boost, windowMs, newAuthorFollowerThreshold } = R.optInSignals.coldStartBoost;

  const createdMs = new Date(post?.createdAt ?? NaN).getTime();
  const isFreshPost = Number.isFinite(createdMs) && rankingAsOf - createdMs <= windowMs;

  const isColdAuthor =
    typeof followerCount === 'number' &&
    Number.isFinite(followerCount) &&
    followerCount >= 0 &&
    followerCount < newAuthorFollowerThreshold;

  return isFreshPost || isColdAuthor ? boost : 1.0;
}

/**
 * `penalizeSeen` — a SOFT de-prioritization (not a hard exclude) of posts the
 * viewer has already seen: the configured penalty (< 1) when the post id is in
 * the viewer's seen set, `1.0` otherwise (or when there is no seen set). Lets a
 * seen post still surface but yield to fresh content.
 */
export function penalizeSeen(post: RankablePost, seenPostIds: Set<string> | undefined): number {
  if (!seenPostIds || seenPostIds.size === 0) {
    return 1.0;
  }
  const id = post?.id ?? '';
  return id && seenPostIds.has(id) ? R.optInSignals.penalizeSeen.penalty : 1.0;
}

/**
 * `verifiedBoost` — a small lift for verified authors. Neutral (1.0) when the
 * verified map is absent, the author is not in it, or the author is not
 * verified; the configured boost when `authorVerified.get(authorId) === true`.
 */
export function verifiedBoost(
  post: RankablePost,
  authorVerified: Map<string, boolean> | undefined,
): number {
  if (!authorVerified) {
    return 1.0;
  }
  const authorId = post?.oxyUserId ? String(post.oxyUserId) : '';
  return authorId && authorVerified.get(authorId) === true
    ? R.optInSignals.verifiedBoost.boost
    : 1.0;
}

/**
 * `trustTierBoost` — a small lift by the author's Oxy standing.
 *
 * Neutral (1.0) whenever the tier map is absent, the author is not in it, or the
 * tier is one this scorer does not weight. Absence is COMMON and means nothing
 * bad: Oxy withholds sanctioned (`restricted`) accounts from the identity batch
 * entirely, so the tiers Mention can observe run `new` → `verified` and an
 * unresolved author is an unresolved author, not a suspect one.
 */
export function trustTierBoost(
  post: RankablePost,
  authorTrustTiers: Map<string, string> | undefined,
): number {
  if (!authorTrustTiers) {
    return 1.0;
  }
  const authorId = post?.oxyUserId ? String(post.oxyUserId) : '';
  const tier = authorId ? authorTrustTiers.get(authorId) : undefined;
  if (!tier) {
    return 1.0;
  }
  const weights: Record<string, number> = R.optInSignals.trustTierBoost;
  const boost = weights[tier];
  return typeof boost === 'number' && Number.isFinite(boost) ? boost : 1.0;
}

/**
 * `dwellTime` — favor posts that hold attention. Reads the post's average
 * impression dwell (ms) from the request-scoped dwell map. Neutral (1.0) when
 * there is no dwell data or the average is below `thresholdMs`; otherwise a
 * lift that scales LINEARLY from `boost` (at the threshold) toward `maxBoost`
 * (reached at 2× the threshold) and clamps there — so an extreme sample can
 * never run away with the score.
 */
export function dwellTimeBoost(
  post: RankablePost,
  dwellAverages: Map<string, number> | undefined,
): number {
  if (!dwellAverages) {
    return 1.0;
  }
  const id = post?.id ?? '';
  const avg = id ? dwellAverages.get(id) : undefined;
  const { thresholdMs, boost, maxBoost } = R.optInSignals.dwellTime;
  if (typeof avg !== 'number' || !Number.isFinite(avg) || avg < thresholdMs) {
    return 1.0;
  }
  const over = (avg - thresholdMs) / thresholdMs; // 0 at threshold, 1 at 2× threshold
  const scaled = boost + over * (maxBoost - boost);
  return Math.min(maxBoost, Math.max(boost, scaled));
}

/**
 * `socialProof` — favor posts that people in the viewer's network (following ∪
 * mutuals) liked or boosted. Reads the request-scoped `postId → distinct
 * network-engager count` map. Neutral (1.0) when there is no data or the count
 * is 0; otherwise `1 + count * perEngager`, clamped to `maxBoost` so a viral
 * post can't run away with the score.
 */
export function socialProofBoost(
  post: RankablePost,
  networkEngagerCounts: Map<string, number> | undefined,
): number {
  if (!networkEngagerCounts) {
    return 1.0;
  }
  const id = post?.id ?? '';
  const count = id ? networkEngagerCounts.get(id) : undefined;
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
    return 1.0;
  }
  const { perEngager, maxBoost } = R.optInSignals.socialProof;
  return Math.min(maxBoost, 1 + count * perEngager);
}

/**
 * `reciprocityBoost` — favor authors the viewer MUTUALLY engages with: an
 * author who is BOTH a mutual follow (in `mutualIdsSet`) AND a learned
 * `preferredAuthor` at or above `minAuthorWeight`. Neutral (1.0) when there are
 * no mutuals, no learned behavior, the author is not a mutual, or the author is
 * not a (sufficiently-weighted) preferred author.
 */
export function reciprocityBoost(
  post: RankablePost,
  userBehavior: RankingUserBehavior | undefined,
  mutualIdsSet: Set<string> | undefined,
): number {
  if (!mutualIdsSet || mutualIdsSet.size === 0 || !userBehavior?.preferredAuthors) {
    return 1.0;
  }
  const authorId = post?.oxyUserId ? String(post.oxyUserId) : '';
  if (!authorId || !mutualIdsSet.has(authorId)) {
    return 1.0;
  }
  const { boost, minAuthorWeight } = R.optInSignals.reciprocityBoost;
  const preference = userBehavior.preferredAuthors.find((a) => a.authorId === authorId);
  return preference && preference.weight >= minAuthorWeight ? boost : 1.0;
}

/**
 * `noveltyBoost` — an EXPLORATION lift for posts whose topics the viewer has
 * NOT recently seen, to break out of topic echo chambers. Neutral (1.0) when
 * there is no recent-topic set, the post has no topics (novelty can't be
 * judged), or ANY of the post's topics is in the recent set; the configured
 * boost when the post has topics and ALL of them are novel to the viewer.
 */
export function noveltyBoost(
  post: RankablePost,
  viewerRecentTopics: Set<string> | undefined,
): number {
  if (!viewerRecentTopics || viewerRecentTopics.size === 0) {
    return 1.0;
  }
  const names = getCanonicalTopics(post)
    .map((t) => (typeof t.name === 'string' ? t.name.toLowerCase() : ''))
    .filter((name) => name.length > 0);
  // The recent set never holds an excluded topic, so such a post would always
  // read as novel; its novelty is not judged.
  if (names.length === 0 || carriesExcludedUserTopic(names)) {
    return 1.0;
  }
  const seenAny = names.some((name) => viewerRecentTopics.has(name));
  return seenAny ? 1.0 : R.optInSignals.noveltyBoost.boost;
}

/**
 * `localBoost` (Phase 4d) — a MODEST lift for LOCAL (first-party) posts. Neutral
 * (1.0) for a federated post (one carrying a `federation` subdoc); the configured
 * boost for a local post (`federation` absent/null). Complements the
 * `federatedBoostWeight` engagement dampening — it nudges first-party content up
 * without suppressing federated discovery.
 */
export function localBoost(post: RankablePost): number {
  const isLocal = post?.federation === undefined || post?.federation === null;
  return isLocal ? R.optInSignals.localBoost.boost : 1.0;
}

/**
 * `portraitBoost` — a lift for a post carrying a PORTRAIT video. Enabled only by
 * the Videos definition, whose surface is full-screen.
 *
 * A multiplier rather than a sort key, and that is the whole point of it — see
 * `MtnConfig.ranking.optInSignals.portraitBoost` for the pagination invariant an
 * absolute portrait-first sort broke.
 */
export function portraitBoost(post: RankablePost): number {
  const media = post?.content?.media;
  if (!Array.isArray(media)) return 1.0;
  // `media` is typed `unknown[]` on `RankablePost` — it is a lean candidate, not
  // a hydrated DTO — so each item is narrowed rather than cast.
  const portrait = media.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const entry = item as { type?: unknown; orientation?: unknown };
    return entry.type === 'video' && entry.orientation === 'portrait';
  });
  return portrait ? R.optInSignals.portraitBoost.boost : 1.0;
}

/**
 * `starterPackBoost` — a BOUNDED lift for a post whose AUTHOR other people curated
 * into their starter packs, weighted by how much those packs were actually USED and
 * by each curator's own follower count.
 *
 * The heavy lifting (which packs count, dedupe by curator, bounding) is the
 * curation POLICY in `services/accounts/starterPackCuration.ts`; the per-author score it
 * produces is resolved ONCE per request alongside the follower counts and handed in
 * as `ctx.authorStarterPackScores`. This scorer is the pure score → multiplier map:
 *
 *   `clamp(1 + scale · log1p(starterPackScore), 1, maxBoost)`
 *
 * Log-scaled so the first genuine curator matters far more than the tenth, and
 * clamped so curation can never dominate the product. Exactly NEUTRAL (1.0) when
 * the map is absent (signal not enabled / resolution failed), the author is not in
 * it (nobody curated them), or the score is non-positive — curation only ever
 * lifts, it never penalizes.
 */
export function starterPackBoost(
  post: RankablePost,
  authorStarterPackScores: Map<string, number> | undefined,
): number {
  if (!authorStarterPackScores || authorStarterPackScores.size === 0) {
    return 1.0;
  }
  const authorId = post?.oxyUserId ? String(post.oxyUserId) : '';
  const score = authorId ? authorStarterPackScores.get(authorId) : undefined;
  if (typeof score !== 'number' || !Number.isFinite(score) || score <= 0) {
    return 1.0;
  }
  const { scale, maxBoost } = R.optInSignals.starterPackBoost;
  return Math.min(maxBoost, Math.max(1, 1 + scale * Math.log1p(score)));
}

/**
 * `languageMismatchPenalty` (Phase 4c) — a SOFT downrank (never a filter) of
 * off-language DISCOVERY posts. Applies the configured penalty (< 1) ONLY when:
 *   - the post is a DISCOVERY candidate (`post._discovery === true` — trusted-lane
 *     posts are never marked, so they are NEVER penalized),
 *   - the viewer's account languages are KNOWN (non-empty), AND
 *   - the post's `postClassification.languages` are KNOWN and DISJOINT from them.
 * Neutral (1.0) in every other case (unmarked post, unknown viewer languages,
 * unclassified post, or any language overlap).
 *
 * `ctx.viewerBaseLanguages` arrives as ISO 639-1 BASE subtags — `loadViewerFeedContext`
 * normalizes the account's BCP-47 locales (`es-ES`) once, at the boundary — so
 * this is a same-unit comparison against `postClassification.languages` and only
 * the POST side needs normalizing to its base (a federated declaration can still carry a
 * region). Region is deliberately ignored: a Mexican Spanish reader reads Spain's
 * Spanish. Both lists are tiny (≤ 3 entries), so the overlap check is a cheap
 * nested scan.
 *
 * This is now the SECOND line of defense, not the only one. `viewerLanguageSql`
 * (`mtn/feed/feedLanguage.ts`) excludes off-language candidates in the discovery
 * QUERIES, because a 0.5x multiplier cannot beat an engagement gap of several
 * orders of magnitude in a score that is a product of eleven signals — measured
 * on production, the anonymous For You page was 48% `de` on a 6.8%-`de` corpus
 * with this penalty already enabled. The penalty still earns its place: it covers
 * what reaches ranking WITHOUT passing one of those queries.
 */
export function languageMismatchPenalty(
  post: RankablePost,
  viewerBaseLanguages: string[] | undefined,
): number {
  if (post?._discovery !== true) {
    return 1.0;
  }
  if (!viewerBaseLanguages || viewerBaseLanguages.length === 0) {
    return 1.0;
  }
  const postLanguages = post?.postClassification?.languages;
  if (!Array.isArray(postLanguages) || postLanguages.length === 0) {
    return 1.0;
  }
  // The same rule as the SQL gate: a translation into the reader's language
  // makes the post readable.
  return readableInViewerLanguages(post, viewerBaseLanguages)
    ? 1.0
    : R.optInSignals.languageMismatchPenalty.penalty;
}

/**
 * A single opt-in scorer: its enable key plus the `(post, ctx)` adapter that
 * pulls the scorer's inputs from the resolved {@link SignalContext}.
 */
interface OptInScorer {
  id: string;
  score(post: RankablePost, ctx: SignalContext): number;
}

/**
 * The opt-in scorers in the FIXED order the composite multiplies them. This
 * order is load-bearing for bit-exact reproduction of the pre-refactor score —
 * do not reorder without re-baselining the golden master.
 */
export const OPT_IN_SIGNALS: readonly OptInScorer[] = [
  { id: 'mediaBoost', score: (post) => mediaBoost(post) },
  { id: 'positivity', score: (post) => positivityBoost(post) },
  { id: 'conversational', score: (post) => conversationalBoost(post) },
  {
    id: 'coldStartBoost',
    score: (post, ctx) =>
      coldStartBoost(post, ctx.authorFollowerCounts?.get(String(post.oxyUserId)), ctx.rankingAsOf),
  },
  { id: 'penalizeSeen', score: (post, ctx) => penalizeSeen(post, ctx.seenPostIdsSet) },
  { id: 'verifiedBoost', score: (post, ctx) => verifiedBoost(post, ctx.authorVerified) },
  { id: 'dwellTime', score: (post, ctx) => dwellTimeBoost(post, ctx.dwellAverages) },
  { id: 'socialProof', score: (post, ctx) => socialProofBoost(post, ctx.networkEngagerCounts) },
  {
    id: 'reciprocityBoost',
    score: (post, ctx) => reciprocityBoost(post, ctx.userBehavior, ctx.mutualIdsSet),
  },
  { id: 'noveltyBoost', score: (post, ctx) => noveltyBoost(post, ctx.viewerRecentTopics) },
  // Phase 4 discovery signals — appended at the END so existing opt-in ordering
  // (and the golden-master product) is unchanged. Both fire only when explicitly
  // enabled (DORMANT until Phase 5), so preset ranking is unaffected.
  { id: 'localBoost', score: (post) => localBoost(post) },
  { id: 'portraitBoost', score: (post) => portraitBoost(post) },
  {
    id: 'languageMismatchPenalty',
    score: (post, ctx) => languageMismatchPenalty(post, ctx.viewerBaseLanguages),
  },
  // Curation signal — appended at the END for the same reason: an existing feed's
  // opt-in product is untouched unless it explicitly enables this signal.
  {
    id: 'starterPackBoost',
    score: (post, ctx) => starterPackBoost(post, ctx.authorStarterPackScores),
  },
  // Standing signal — appended at the END for the same reason as the two above:
  // an existing feed's opt-in product is byte-identical unless it enables this.
  { id: 'trustTierBoost', score: (post, ctx) => trustTierBoost(post, ctx.authorTrustTiers) },
  // Video-surface opt-in signals — appended at the END so non-video feeds and
  // golden-master baselines are untouched.
  {
    id: 'videoRetention',
    score: (post, ctx) =>
      videoRetentionBoost(post, ctx.videoRetentionStats, ctx.videoRetentionPriors),
  },
  {
    id: 'videoDurationMatch',
    score: (post, ctx) =>
      videoDurationMatchBoost(post, ctx.preferredVideoDurationBand, ctx.watchAnchorDurationBand),
  },
  { id: 'lowResolutionPenalty', score: (post) => lowResolutionPenalty(post) },
];

/** The duration band of the post's first video with a known length. */
export function postVideoDurationBand(post: RankablePost): VideoDurationBand | undefined {
  const media = post?.content?.media;
  if (!Array.isArray(media)) return undefined;
  for (const item of media) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as { type?: unknown; durationSec?: unknown };
    if (entry.type === 'video' && typeof entry.durationSec === 'number') {
      const band = durationBandOf(entry.durationSec);
      if (band) return band;
    }
  }
  return undefined;
}

/**
 * `videoRetention` — lifts videos their viewers watch through and lowers the
 * ones they leave, from the players' playback summaries
 * (`MtnConfig.ranking.optInSignals.videoRetention`). The video's average watched
 * share and completion rate are smoothed toward its duration band's prior with
 * `priorWeight` views of weight, so a video with no views is exactly neutral
 * (`1.0`): a new video is not buried, it is read as typical until its own views
 * say otherwise.
 */
export function videoRetentionBoost(
  post: RankablePost,
  retentionStats: Map<string, VideoRetentionStats> | undefined,
  priors: VideoRetentionPriors | undefined,
): number {
  const stats = post?.id ? retentionStats?.get(post.id) : undefined;
  if (!stats || !(stats.sampleCount > 0)) return 1.0;
  const config = R.optInSignals.videoRetention;
  const band = postVideoDurationBand(post) ?? 'all';
  const prior = priors?.[band] ?? config.defaultPriors[band];
  const views = stats.sampleCount;
  const weight = config.priorWeight;
  const share = (stats.avgCompletionRatio * views + prior.ratio * weight) / (views + weight);
  const completion = (stats.completionRate * views + prior.completion * weight) / (views + weight);
  const lift = share - prior.ratio + config.completionWeight * (completion - prior.completion);
  return Math.min(config.max, Math.max(config.min, 1 + config.liftScale * lift));
}

/**
 * `videoDurationMatch` — nudges videos whose duration band (`short` < 60s,
 * `medium` 1–10m, `long` >= 10m) matches either the Watch anchor video or the
 * viewer's inferred duration preference from `watch_history`.
 */
export function videoDurationMatchBoost(
  post: RankablePost,
  preferredBand: VideoDurationBand | undefined,
  anchorBand: VideoDurationBand | undefined,
): number {
  const targetBand = anchorBand ?? preferredBand;
  if (!targetBand) return 1.0;
  const postBand = postVideoDurationBand(post);
  if (!postBand) return 1.0;
  if (postBand === targetBand) return 1.18;
  // On Watch (`anchorBand` set), gently avoid jumping from a long-form video into a short clip.
  if (anchorBand === 'long' && postBand === 'short') return 0.9;
  return 1.0;
}

/**
 * The short edge (the "p") of the post's sharpest video with stored dimensions,
 * or `undefined` when none of its videos has them.
 */
export function videoShortEdgePx(post: RankablePost): number | undefined {
  const media = post?.content?.media;
  if (!Array.isArray(media)) return undefined;
  let best: number | undefined;
  for (const item of media) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as { type?: unknown; width?: unknown; height?: unknown };
    if (entry.type !== 'video') continue;
    const { width, height } = entry;
    if (typeof width !== 'number' || typeof height !== 'number') continue;
    if (!(width > 0) || !(height > 0)) continue;
    const shortEdge = Math.min(width, height);
    if (best === undefined || shortEdge > best) best = shortEdge;
  }
  return best;
}

/**
 * `lowResolutionPenalty` — a mild multiplier (< 1) for a video whose short edge
 * is under 480 px, per `MtnConfig.ranking.optInSignals.lowResolutionPenalty`.
 * Neutral (`1.0`) at 480p and above, for a post without video, and for a video
 * whose dimensions were never stored (a remote video Mention could not
 * measure): an unknown resolution is not a low one.
 */
export function lowResolutionPenalty(post: RankablePost): number {
  const shortEdge = videoShortEdgePx(post);
  if (shortEdge === undefined) return 1.0;
  for (const tier of R.optInSignals.lowResolutionPenalty.tiers) {
    if (shortEdge < tier.belowPx) return tier.multiplier;
  }
  return 1.0;
}

/**
 * Compose the enabled opt-in signal multipliers for a post. Returns exactly
 * `1.0` when the definition enabled no opt-in signals (the preset default), so
 * this is a no-op for For You / Explore / Videos / Media. Each enabled scorer is
 * still individually default-neutral when its data is missing. Multiplies in the
 * fixed {@link OPT_IN_SIGNALS} order (left fold from 1.0) to match the
 * pre-refactor behavior byte-for-byte.
 */
export function composeOptInSignals(post: RankablePost, ctx: SignalContext): number {
  const enabled = ctx.enabledSignals;
  if (!enabled || enabled.size === 0) {
    return 1.0;
  }
  let multiplier = 1.0;
  for (const signal of OPT_IN_SIGNALS) {
    if (enabled.has(signal.id)) {
      multiplier *= signal.score(post, ctx);
    }
  }
  return multiplier;
}

export const optInSignal: RankingSignal = {
  id: 'optIn',
  group: 'personalization',
  optIn: true,
  score: composeOptInSignals,
};
