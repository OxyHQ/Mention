import { authorInstanceWeight, instanceWeights } from '../ethos/instanceEthos';
import { loadUserBehavior } from '../../db/userProfile/userBehaviorRepository';
import { MtnConfig } from '@mention/shared-types';
import { extractFollowingIds } from '../../utils/privacyHelpers';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';
import { explainRanking } from '../../mtn/feed/RankingExplainer';
import type { SignalCombiner } from './ranking/signals/types';
import { productCombiner } from './ranking/combiner';
import { RANKING_SIGNALS, newGroupProducts } from './ranking/signals/registry';
import {
  buildBehaviorSets,
  buildSignalContext,
  type BehaviorSets,
  type CalculatePostScoreContext,
  type FeedRankingSettings,
  type OptInSignalContext,
  type RankablePost,
  type RankingUserBehavior,
} from './ranking/signalContext';
import { engagementScore } from './ranking/signals/engagement';
import { authorityScore } from './ranking/signals/authority';
import { getStoryIndex, storyOf } from '../trending/storyIndex';
import type { CachedUserSummary } from '../accounts/userSummaryCache';
import type { VideoDurationBand } from '../watch/videoSignals';
import {
  coldStartBoost,
  conversationalBoost,
  dwellTimeBoost,
  languageMismatchPenalty,
  localBoost,
  mediaBoost,
  noveltyBoost,
  penalizeSeen,
  positivityBoost,
  reciprocityBoost,
  socialProofBoost,
  starterPackBoost,
  verifiedBoost,
  trustTierBoost,
} from './ranking/signals/optIn';

/**
 * FeedRankingService — Advanced feed ranking algorithm
 * Similar to Twitter/X and Facebook's feed algorithms.
 *
 * The per-post score is a PRODUCT of modular, pure ranking SIGNALS (see
 * `services/feed/ranking/signals/*`): engagement, recency, relationship, authority,
 * personalization, quality, trending velocity, time-of-day, thread boost,
 * negative penalty, and the opt-in composite. This service is the ORCHESTRATOR:
 * it resolves the per-request {@link SignalContext} once, iterates the ordered
 * registry, guards each contribution, combines them with the configured
 * {@link SignalCombiner}, and attaches the `_rank*` breakdown for the
 * `RankingExplainer`. It also owns the pool-level pipeline in {@link rankPosts}
 * (in-memory engagement memoization, large-set approximate prefilter, the
 * sequential diversity pass, and final sort).
 */
export class FeedRankingService {
  private readonly LARGE_CANDIDATE_SET_THRESHOLD = 1000; // Use approximate ranking for sets larger than this
  private readonly TOP_K_FOR_APPROXIMATE = 500; // Top K posts to fully rank when using approximate method

  // Weight configuration sourced from MtnConfig (single source of truth).
  private readonly R = MtnConfig.ranking;

  private readonly combiner: SignalCombiner = productCombiner;

  /**
   * Resolve per-author summary maps for the unique authors of a candidate post
   * set, in a SINGLE pass:
   *   - `followerCounts` (`authorId → followerCount`) for the author-authority
   *     signal,
   *   - `verified` (`authorId → isVerified`) for the opt-in `verifiedBoost` signal,
   *     and
   *   - `starterPackScores` (`authorId → curation score`) for the opt-in
   *     `starterPackBoost` signal.
   *
   * Backed by the shared Redis user-summary cache + a single bulk Oxy fetch for
   * cold authors, so the common case (warm cache) is one Redis round trip with no
   * Oxy call. The curation score is computed and cached alongside the identity on
   * that same cache-fill (`applyStarterPackScores` (`services/posts/postHydration/userSummaries.ts`)), so it
   * costs NO extra query here. Authors whose value is unavailable are simply absent
   * from the relevant map and fall back to a neutral multiplier.
   */
  private async resolveAuthorSummaries(
    posts: RankablePost[],
    prefetched?: ReadonlyMap<string, CachedUserSummary>,
  ): Promise<{
    followerCounts: Map<string, number>;
    verified: Map<string, boolean>;
    starterPackScores: Map<string, number>;
    trustTiers: Map<string, string>;
    /** A remote author's instance (its host), for the per-instance Ethos weight. */
    instances: Map<string, string>;
  }> {
    const followerCounts = new Map<string, number>();
    const instances = new Map<string, string>();
    const verified = new Map<string, boolean>();
    const starterPackScores = new Map<string, number>();
    const trustTiers = new Map<string, string>();

    const authorIds = Array.from(
      new Set(
        posts
          .map((p) => (p?.oxyUserId ? String(p.oxyUserId) : ''))
          .filter((id): id is string => id.length > 0),
      ),
    );
    if (authorIds.length === 0) {
      return { followerCounts, verified, starterPackScores, trustTiers, instances };
    }

    try {
      // Lazy import to avoid any module-load ordering coupling between the
      // ranking and hydration services.
      const { resolveUserSummaries } = await import('../posts/PostHydrationService.js');
      // The engine resolves this same author set one step earlier when the feed's
      // gate asks about accounts, and hands the map down. Only the ids it did not
      // cover are fetched — a PARTIAL map is therefore fine, which is what keeps
      // this correct if the engine's own resolution degraded. In the common case
      // it covered everything, and nothing is fetched at all.
      const resolved = new Map<string, CachedUserSummary>(prefetched ?? []);
      const missing = authorIds.filter((id) => !resolved.has(id));
      if (missing.length > 0) {
        for (const [authorId, value] of await resolveUserSummaries(missing)) {
          resolved.set(authorId, value);
        }
      }
      for (const [authorId, value] of resolved) {
        // Oxy's count for everyone, native and federated alike: an origin's own
        // follower total never ranks a federated author above a native one.
        if (typeof value.followerCount === 'number') {
          followerCounts.set(authorId, value.followerCount);
        }
        if (typeof value.user?.verified === 'boolean') {
          verified.set(authorId, value.user.verified);
        }
        if (typeof value.starterPackScore === 'number') {
          starterPackScores.set(authorId, value.starterPackScore);
        }
        if (typeof value.ethosTier === 'string' && value.ethosTier.length > 0) {
          trustTiers.set(authorId, value.ethosTier);
        }
        const instance = value.user?.federation?.domain;
        if (instance) instances.set(authorId, instance.toLowerCase());
      }
    } catch (error) {
      logger.warn('Failed to resolve author summaries for ranking signals:', error);
    }

    return { followerCounts, verified, starterPackScores, trustTiers, instances };
  }

  /**
   * Resolve the per-request OPT-IN (Phase 2b) signal context for a candidate
   * pool. Each map/set is populated ONLY when its signal appears in
   * `enabledSignals`, so a feed that enables no opt-in signals (every preset)
   * returns an effectively-empty context and every opt-in scorer stays neutral —
   * no extra queries, no ranking change. Every resolution is fail-soft: a failure
   * yields an absent map, which the scorer treats as "no signal" (neutral).
   *
   * Content signals (`mediaBoost` / `positivity` / `conversational` /
   * `coldStartBoost`) read only fields already on the candidate post (plus the
   * follower counts resolved for authority), so they need nothing resolved here.
   */
  private async resolveOptInContext(params: {
    posts: RankablePost[];
    userId: string | undefined;
    enabledSignals: Set<string> | undefined;
    /** Verified flags already resolved alongside the authority follower counts. */
    authorVerified: Map<string, boolean>;
    /** Starter-pack curation scores already resolved alongside the follower counts. */
    authorStarterPackScores: Map<string, number>;
    /** Account standing tiers already resolved alongside the follower counts. */
    authorTrustTiers: Map<string, string>;
    /** The viewer's seen post ids (for `penalizeSeen`). */
    seenPostIds?: string[];
    /** The viewer's following ids (for `socialProof`'s network set). */
    followingIds: string[];
    socialEngagerIds?: string[];
    rankingAsOf?: number;
    /** The viewer's mutual ids (for `socialProof` + `reciprocityBoost`). */
    mutualIds?: string[];
    preferredVideoDurationBand?: VideoDurationBand;
    watchAnchorDurationBand?: VideoDurationBand;
  }): Promise<OptInSignalContext> {
    const {
      posts,
      userId,
      enabledSignals,
      authorVerified,
      authorStarterPackScores,
      authorTrustTiers,
      seenPostIds,
      followingIds,
      mutualIds,
    } = params;
    if (!enabledSignals || enabledSignals.size === 0) {
      return {};
    }

    const optIn: OptInSignalContext = { enabledSignals };
    const postIds = (): string[] => posts.map((p) => p?.id ?? '').filter((id) => id.length > 0);

    if (enabledSignals.has('verifiedBoost')) {
      optIn.authorVerified = authorVerified;
    }

    if (enabledSignals.has('starterPackBoost')) {
      optIn.authorStarterPackScores = authorStarterPackScores;
    }

    if (enabledSignals.has('trustTierBoost')) {
      optIn.authorTrustTiers = authorTrustTiers;
    }

    if (enabledSignals.has('penalizeSeen') && seenPostIds && seenPostIds.length > 0) {
      optIn.seenPostIdsSet = new Set(seenPostIds);
    }

    if (enabledSignals.has('reciprocityBoost') && mutualIds && mutualIds.length > 0) {
      optIn.mutualIdsSet = new Set(mutualIds);
    }

    // The three loaded signals are independent reads, so they run concurrently:
    // awaited one after another they were three round trips of latency in front
    // of every ranked page.
    const loads: Promise<void>[] = [];

    if (enabledSignals.has('dwellTime')) {
      loads.push(
        (async () => {
          const { getDwellAverages } = await import('../engagement/dwellAggregate.js');
          optIn.dwellAverages = await getDwellAverages(postIds());
        })(),
      );
    }

    if (enabledSignals.has('socialProof')) {
      const engagerIds =
        params.socialEngagerIds ??
        Array.from(new Set([...(followingIds ?? []), ...(mutualIds ?? [])]));
      if (engagerIds.length > 0) {
        loads.push(
          (async () => {
            const { getNetworkEngagerCounts } = await import('../engagement/networkEngagement.js');
            const asOf = new Date(params.rankingAsOf ?? Date.now());
            optIn.networkEngagerCounts = await getNetworkEngagerCounts(postIds(), engagerIds, {
              asOf,
              since: new Date(asOf.getTime() - MtnConfig.feed.candidateSources.recencyWindowMs),
            });
          })(),
        );
      }
    }

    if (enabledSignals.has('noveltyBoost') && userId) {
      loads.push(
        (async () => {
          const { getRecentTopics } = await import('./viewerRecentTopics.js');
          optIn.viewerRecentTopics = await getRecentTopics(userId);
        })(),
      );
    }

    if (enabledSignals.has('videoRetention')) {
      loads.push(
        (async () => {
          const { getVideoRetentionPriors, getVideoRetentionStats } = await import(
            '../watch/videoSignals.js'
          );
          [optIn.videoRetentionStats, optIn.videoRetentionPriors] = await Promise.all([
            getVideoRetentionStats(postIds()),
            getVideoRetentionPriors(),
          ]);
        })(),
      );
    }

    if (enabledSignals.has('videoDurationMatch')) {
      if (params.preferredVideoDurationBand) {
        optIn.preferredVideoDurationBand = params.preferredVideoDurationBand;
      }
      if (params.watchAnchorDurationBand) {
        optIn.watchAnchorDurationBand = params.watchAnchorDurationBand;
      }
    }

    await Promise.all(loads);
    return optIn;
  }

  /**
   * Author-authority multiplier from the author's follower count — a bounded
   * popularity floor. Public delegator to the pure `authorityScore` signal so
   * controllers/tests can reuse it directly.
   */
  public calculateAuthorityScore(followerCount: number | undefined): number {
    return authorityScore(followerCount);
  }

  // ---------------------------------------------------------------------------
  // OPT-IN (Phase 2b) signal delegators.
  //
  // Each forwards to the pure scorer in `ranking/signals/optIn`, preserving the
  // public surface controllers/tests call directly. Applied to the score ONLY
  // for the signals a feed definition enabled (via the opt-in composite in the
  // registry); these delegators expose the individual scorers for reuse.
  // ---------------------------------------------------------------------------

  /** `mediaBoost` — favor posts that carry media. See `ranking/signals/optIn`. */
  public calculateMediaBoost(post: RankablePost): number {
    return mediaBoost(post);
  }

  /** `positivity` — favor classified positive-sentiment posts. */
  public calculatePositivityBoost(post: RankablePost): number {
    return positivityBoost(post);
  }

  /** `conversational` — favor constructive / conversational posts. */
  public calculateConversationalBoost(post: RankablePost): number {
    return conversationalBoost(post);
  }

  /** `coldStartBoost` — discovery lift for fresh posts / low-follower authors. */
  public calculateColdStartBoost(post: RankablePost, followerCount: number | undefined): number {
    return coldStartBoost(post, followerCount);
  }

  /** `penalizeSeen` — soft de-prioritization of already-seen posts. */
  public calculatePenalizeSeen(post: RankablePost, seenPostIds: Set<string> | undefined): number {
    return penalizeSeen(post, seenPostIds);
  }

  /** `verifiedBoost` — small lift for verified authors. */
  public calculateVerifiedBoost(
    post: RankablePost,
    authorVerified: Map<string, boolean> | undefined,
  ): number {
    return verifiedBoost(post, authorVerified);
  }

  /** `trustTierBoost` — small lift by the author's Oxy account standing. */
  public calculateTrustTierBoost(
    post: RankablePost,
    authorTrustTiers: Map<string, string> | undefined,
  ): number {
    return trustTierBoost(post, authorTrustTiers);
  }

  /** `dwellTime` — favor high-dwell posts. */
  public calculateDwellTimeBoost(
    post: RankablePost,
    dwellAverages: Map<string, number> | undefined,
  ): number {
    return dwellTimeBoost(post, dwellAverages);
  }

  /** `socialProof` — favor posts engaged by the viewer's network. */
  public calculateSocialProofBoost(
    post: RankablePost,
    networkEngagerCounts: Map<string, number> | undefined,
  ): number {
    return socialProofBoost(post, networkEngagerCounts);
  }

  /** `reciprocityBoost` — favor mutual + preferred authors. */
  public calculateReciprocityBoost(
    post: RankablePost,
    userBehavior: RankingUserBehavior | undefined,
    mutualIdsSet: Set<string> | undefined,
  ): number {
    return reciprocityBoost(post, userBehavior, mutualIdsSet);
  }

  /** `noveltyBoost` — exploration lift for novel-topic posts. */
  public calculateNoveltyBoost(
    post: RankablePost,
    viewerRecentTopics: Set<string> | undefined,
  ): number {
    return noveltyBoost(post, viewerRecentTopics);
  }

  /** `localBoost` — modest lift for local (non-federated) posts. */
  public calculateLocalBoost(post: RankablePost): number {
    return localBoost(post);
  }

  /** `languageMismatchPenalty` — soft downrank of off-language discovery posts. */
  public calculateLanguageMismatchPenalty(
    post: RankablePost,
    viewerBaseLanguages: string[] | undefined,
  ): number {
    return languageMismatchPenalty(post, viewerBaseLanguages);
  }

  /** `starterPackBoost` — bounded lift for authors curated into others' starter packs. */
  public calculateStarterPackBoost(
    post: RankablePost,
    authorStarterPackScores: Map<string, number> | undefined,
  ): number {
    return starterPackBoost(post, authorStarterPackScores);
  }

  /**
   * Calculate the comprehensive feed score for a single post.
   *
   * ORCHESTRATOR: builds the per-request {@link SignalContext} once, iterates the
   * ordered {@link RANKING_SIGNALS} registry, guards each contribution against
   * NaN/Infinity, combines them with the configured {@link SignalCombiner}
   * (product by default), and clamps to a non-negative score. In the SAME pass it
   * accumulates each signal's multiplier into its explainer group so the
   * `_rank*` breakdown fields (read by `RankingExplainer`) are reproduced exactly:
   *   - engagement, recency
   *   - relationship = relationship · authority
   *   - personalization = personalization · optIn
   *   - quality = quality · trendingVelocity · timeOfDay · threadBoost
   *   - diversity = negativePenalty
   *
   * @param post - Post document (mutated in place with the `_rank*` breakdown).
   * @param userId - Oxy user ID (from req.user?.id) or undefined for anonymous.
   * @param context - Additional ranking context (following, behavior, opt-in…).
   */
  public async calculatePostScore(
    post: RankablePost,
    userId: string | undefined, // Oxy user ID
    context: CalculatePostScoreContext = {},
  ): Promise<number> {
    // Guard each sub-score against NaN/Infinity, per-signal fallback (1 = neutral).
    const safe = (score: number, fallback: number): number =>
      Number.isFinite(score) ? score : fallback;

    const ctx = buildSignalContext(userId, context);

    // Collect each signal's guarded contribution (in registry order) and, in the
    // same pass, accumulate it into its explainer group.
    const contributions = new Map<string, number>();
    const groupProducts = newGroupProducts();
    for (const signal of RANKING_SIGNALS) {
      const key =
        signal.id === 'trendingVelocity'
          ? 'trending'
          : signal.id === 'threadBoost'
            ? 'quality'
            : signal.id;
      // Access/safety remains mandatory. The opt-in dispatcher gates its own set.
      if (
        ctx.authoritativeSignals &&
        signal.id !== 'negativePenalty' &&
        signal.id !== 'optIn' &&
        !ctx.enabledSignals?.has(key)
      )
        continue;
      const value = safe(signal.score(post, ctx), signal.fallback ?? 1);
      contributions.set(signal.id, value);
      groupProducts[signal.group] *= value;
    }

    const finalScore = this.combiner(contributions);
    const safeScore = Math.max(0, finalScore); // Ensure non-negative

    // Attach ranking factor breakdowns for RankingExplainer.
    post._rankEngagement = groupProducts.engagement;
    post._rankRecency = groupProducts.recency;
    post._rankRelationship = groupProducts.relationship;
    post._rankPersonalization = groupProducts.personalization;
    post._rankQuality = groupProducts.quality;
    post._rankDiversity = groupProducts.diversity;

    return safeScore;
  }

  /**
   * Calculate diversity penalty to avoid echo chambers.
   *
   * Used ONLY by the sequential diversity pass in {@link rankPosts} (which feeds
   * it the running `recentAuthorsSet` / `recentTopicsSet`). It is NOT part of the
   * per-post `calculatePostScore` product: there the recent-* sets are always
   * empty, so the factor was always `1.0` and has been removed as dead code.
   */
  private calculateDiversityPenalty(
    post: RankablePost,
    recentAuthorsSet: Set<string>,
    recentTopicsSet: Set<string>,
    recentStories: Set<string>,
    story: string | null,
    diversitySettings?: FeedRankingSettings['diversity'],
  ): number {
    // If diversity is disabled, return no penalty
    if (diversitySettings?.enabled === false) {
      return 1.0;
    }

    // Use user settings or defaults
    const sameAuthorPenalty =
      diversitySettings?.sameAuthorPenalty ?? this.R.diversity.sameAuthorPenalty;
    const sameTopicPenalty =
      diversitySettings?.sameTopicPenalty ?? this.R.diversity.sameTopicPenalty;

    let penalty = 1.0;

    // Penalize if same author appeared recently
    if (post.oxyUserId && recentAuthorsSet.has(post.oxyUserId)) {
      penalty *= sameAuthorPenalty;
    }

    // Penalize if same topics appeared recently
    if (post.hashtags && post.hashtags.length > 0) {
      const recentTopicMatches = post.hashtags.filter((tag: string) =>
        recentTopicsSet.has(tag.toLowerCase()),
      );

      if (recentTopicMatches.length > 0) {
        penalty *= sameTopicPenalty;
      }
    }

    // Penalize the fifth telling of one event, which the two penalties above
    // cannot see: they key on author and on hashtag, and a story told by five
    // accounts under five different tags matches neither. Only posts belonging
    // to a story the trend batch actually found are affected.
    if (story && recentStories.has(story)) {
      penalty *= this.R.diversity.sameStoryPenalty;
    }

    return penalty;
  }

  /**
   * Rank and sort posts by score.
   * Optimized with batch processing and score caching.
   *
   * @param posts - Array of post documents to rank
   * @param userId - Oxy user ID (from req.user?.id) or undefined for anonymous users
   * @param context - Additional context (followingIds, userBehavior, feedSettings)
   */
  async rankPosts<T extends RankablePost>(
    posts: T[],
    userId: string | undefined, // Oxy user ID
    context: {
      rankingAsOf?: number;
      authoritativeSignals?: boolean;
      preserveCandidates?: boolean;
      followingIds?: string[]; // Array of Oxy user IDs
      socialEngagerIds?: string[]; // Eligible followed actors, after negative/privacy exclusions
      activitySubscribedAuthorIds?: string[];
      userBehavior?: RankingUserBehavior;
      feedSettings?: FeedRankingSettings; // User feed settings
      /**
       * Oxy authorId → follower count for the author-authority signal. When
       * omitted, it is resolved here from the candidate posts' authors (cache +
       * bulk fetch). Pass it explicitly to reuse counts already in hand and
       * avoid the resolution round trip.
       */
      authorFollowerCounts?: Map<string, number>;
      /**
       * Whether the viewer opted in to sensitive/NSFW content. Threaded into
       * per-post scoring so the sensitive/NSFW hard-zero is applied ONLY for
       * safe-for-work viewers. Defaults to false (SFW), so anonymous and
       * default viewers behave exactly as before.
       */
      showSensitiveContent?: boolean;
      /**
       * The `weightKey`s of the OPT-IN (Phase 2b) ranking signals the feed
       * definition enabled. Absent/empty for every preset feed, so preset ranking
       * is unchanged; a custom feed forwards its enabled opt-in signals here.
       */
      enabledSignals?: Set<string>;
      /**
       * The viewer's already-seen post ids — resolved into a set for the
       * `penalizeSeen` opt-in signal. Only consumed when `penalizeSeen` is enabled.
       */
      seenPostIds?: string[];
      /**
       * The viewer's mutual-follow author ids — used by the `socialProof`
       * (network = following ∪ mutuals) and `reciprocityBoost` opt-in signals.
       * Only consumed when one of those signals is enabled.
       */
      mutualIds?: string[];
      /**
       * The viewer's account languages (BCP-47 locales), forwarded to the
       * `languageMismatchPenalty` opt-in signal, which matches them against a
       * post's ISO 639-1 classification languages on the base subtag.
       * Empty/absent ⇒ neutral. Only consumed when that signal is enabled.
       */
      viewerBaseLanguages?: string[];
      /**
       * Author identities the FeedEngine already resolved for its author-aware
       * gate. Supplying them means one resolution per request instead of two; ids
       * it does not cover are still fetched here, so a degraded or partial map is
       * safe to pass.
       */
      authorSummaries?: ReadonlyMap<string, CachedUserSummary>;
      /** Dominant video duration band inferred from viewer's watch history. */
      preferredVideoDurationBand?: VideoDurationBand;
      /** Duration band of the active Watch `relatedTo` anchor video. */
      watchAnchorDurationBand?: VideoDurationBand;
    } = {},
  ): Promise<T[]> {
    const rankingStartTime = Date.now();
    const rankingAsOf = context.rankingAsOf ?? rankingStartTime;

    // Early return for empty posts
    if (posts.length === 0) {
      return [];
    }

    // Load user behavior if not provided (batch load once)
    let userBehavior: RankingUserBehavior | undefined = context.userBehavior;
    if (userId && !userBehavior) {
      try {
        userBehavior = (await loadUserBehavior(userId)) ?? undefined;
      } catch (error) {
        logger.warn('Failed to load user behavior:', error);
      }
    }

    // Get following list if not provided (batch load once)
    let followingIds = context.followingIds;
    if (userId && !followingIds) {
      try {
        // Service-authed Oxy client — the process-wide request-auth client is
        // unauthenticated and reserved for validating incoming request tokens
        // (`oxy.auth()`), so resolving the following list on it returns nothing.
        const followingRes = await getServiceOxyClient().follows.following(userId);
        followingIds = extractFollowingIds(followingRes);
      } catch (error) {
        logger.warn('Failed to load following list:', error);
        followingIds = [];
      }
    }

    // Pre-compute Sets for O(1) lookups in scoring loop
    const followingIdsSet = new Set(followingIds || []);
    const behaviorSets: BehaviorSets | undefined = buildBehaviorSets(
      userBehavior,
      context.enabledSignals,
    );

    // Resolve author summaries ONCE for the authority signal (follower counts) and,
    // in the same pass, the verified flags the opt-in `verifiedBoost` reads plus the
    // curation scores the opt-in `starterPackBoost` reads. Skipped entirely when the
    // caller supplied follower counts (then both opt-in maps are empty → those
    // signals stay neutral, exactly as `verifiedBoost` already behaved).
    const {
      followerCounts: resolvedFollowerCounts,
      verified: authorVerified,
      starterPackScores: authorStarterPackScores,
      trustTiers: authorTrustTiers,
      instances: authorInstances,
    } = context.authorFollowerCounts
      ? {
          followerCounts: context.authorFollowerCounts,
          verified: new Map<string, boolean>(),
          starterPackScores: new Map<string, number>(),
          trustTiers: new Map<string, string>(),
          instances: new Map<string, string>(),
        }
      : await this.resolveAuthorSummaries(posts, context.authorSummaries);
    const authorFollowerCounts = resolvedFollowerCounts;

    // Resolve the OPT-IN (Phase 2b) signal context ONCE for this request. Every
    // per-signal resolution is gated on the signal being enabled, so a feed that
    // enables no opt-in signals (every preset) pays nothing here and its scoring
    // is unchanged.
    const optInContext = await this.resolveOptInContext({
      posts,
      userId,
      enabledSignals: context.enabledSignals,
      authorVerified,
      authorStarterPackScores,
      authorTrustTiers,
      seenPostIds: context.seenPostIds,
      followingIds: followingIds ?? [],
      socialEngagerIds: context.socialEngagerIds,
      rankingAsOf: context.rankingAsOf,
      mutualIds: context.mutualIds,
      preferredVideoDurationBand: context.preferredVideoDurationBand,
      watchAnchorDurationBand: context.watchAnchorDurationBand,
    });

    // Pre-compute engagement scores once per post, in memory. `engagementScore`
    // is a PURE function of fields already loaded on the post (`stats`/`metadata`),
    // so computing it directly is strictly cheaper than any Redis round trip — a
    // per-post cache would add 150–500 network hops per feed request to memoize a
    // few microseconds of arithmetic. The map memoizes within this request so the
    // approximate prefilter and per-post scoring share one computation per post.
    const engagementScoreCache = new Map<string, number>();
    for (const post of posts) {
      const postId = post.id ?? '';
      if (!engagementScoreCache.has(postId)) {
        engagementScoreCache.set(postId, engagementScore(post));
      }
    }

    // For large candidate sets, use approximate ranking (top-k selection)
    let postsToRank = posts;
    if (!context.preserveCandidates && posts.length > this.LARGE_CANDIDATE_SET_THRESHOLD) {
      logger.debug(`Using approximate ranking for large candidate set (${posts.length} posts)`);
      // Quick pre-ranking based on engagement score only (fast approximation)
      const quickScores = posts.map((post, index) => {
        const postId = post.id ?? '';
        const engagementScoreValue = engagementScoreCache.get(postId) || 0;
        // Simple recency boost
        const createdMs = new Date(post.createdAt ?? NaN).getTime();
        const postAge = isNaN(createdMs) ? Infinity : (rankingAsOf - createdMs) / (1000 * 60 * 60);
        const recencyBoost = postAge < 24 ? Math.exp(-postAge / 24) : 0.1;
        return {
          post,
          quickScore: engagementScoreValue * recencyBoost,
          originalIndex: index,
        };
      });

      // Sort by quick score and take top K
      quickScores.sort((a, b) => b.quickScore - a.quickScore);
      postsToRank = quickScores.slice(0, this.TOP_K_FOR_APPROXIMATE).map((item) => item.post);
      logger.debug(
        `Reduced candidate set from ${posts.length} to ${postsToRank.length} posts for full ranking`,
      );
    }

    // Calculate base scores for all posts in parallel (without diversity)
    // Preserve original index to maintain the source's createdAt sort order for tie-breaking
    const activitySubscribedAuthorIdsSet = new Set(context.activitySubscribedAuthorIds ?? []);
    const postsWithBaseScores = await Promise.all(
      postsToRank.map(async (post, originalIndex) => {
        const score = await this.calculatePostScore(post, userId, {
          userBehavior,
          rankingAsOf,
          authoritativeSignals: context.authoritativeSignals,
          feedSettings: context.feedSettings,
          engagementScoreCache,
          followingIdsSet,
          activitySubscribedAuthorIdsSet,
          behaviorSets,
          authorFollowerCounts,
          showSensitiveContent: context.showSensitiveContent,
          viewerBaseLanguages: context.viewerBaseLanguages,
          ...optInContext,
        });
        return { post, score, originalIndex };
      }),
    );

    // Apply diversity penalty sequentially — each post's penalty depends on previously seen authors/topics
    // Per-slice awareness: posts that will be grouped into the same thread slice
    // (same threadId + same oxyUserId) only penalize once for their author
    const recentAuthorsSet = new Set<string>();
    const recentTopicsSet = new Set<string>();
    const recentStories = new Set<string>();
    const penalizedThreadIds = new Set<string>();
    // One read for the whole page, and a synchronous one: the index is a small
    // in-process map that refreshes itself in the background, so ranking never
    // waits on the database for a refinement it can do without. Empty until the
    // first refresh lands, which costs that page nothing but the penalty.
    const storyIndex = getStoryIndex();
    const safe = (v: number, fallback: number = 1) => (Number.isFinite(v) ? v : fallback);

    // Per-instance Ethos: a remote instance juries keep confirming as spam weighs a little
    // less for readers who do not follow the author. Empty (so nothing is weighed) while
    // Oxy's Ethos scoring is off or unreachable.
    const instanceWeightsByDomain = await instanceWeights();

    const postsWithScores = postsWithBaseScores.map((item) => {
      // For thread children by the same author, skip diversity penalty
      // if the thread root was already counted (they'll appear in the same slice)
      const threadKey =
        item.post.threadId && item.post.oxyUserId
          ? `${item.post.threadId}:${item.post.oxyUserId}`
          : null;
      const isAlreadyPenalizedThread = threadKey && penalizedThreadIds.has(threadKey);

      const story = storyOf(item.post.postClassification?.trendTerms, storyIndex);
      const diversityPenalty =
        isAlreadyPenalizedThread ||
        (context.authoritativeSignals && !context.enabledSignals?.has('diversity'))
          ? 1.0 // Skip penalty — this post will be grouped with its thread root
          : safe(
              this.calculateDiversityPenalty(
                item.post,
                recentAuthorsSet,
                recentTopicsSet,
                recentStories,
                story,
                context.feedSettings?.diversity,
              ),
            );

      // Track this post's author/topics for subsequent posts
      if (item.post.oxyUserId && !isAlreadyPenalizedThread) {
        recentAuthorsSet.add(item.post.oxyUserId);
      }
      if (item.post.hashtags && !isAlreadyPenalizedThread) {
        item.post.hashtags.forEach((tag: string) => {
          recentTopicsSet.add(tag.toLowerCase());
        });
      }
      if (story && !isAlreadyPenalizedThread) {
        recentStories.add(story);
      }
      if (threadKey) {
        penalizedThreadIds.add(threadKey);
      }

      const instanceWeight = authorInstanceWeight(
        item.post.oxyUserId,
        authorInstances,
        instanceWeightsByDomain,
        followingIdsSet,
      );

      return { ...item, score: item.score * diversityPenalty * instanceWeight };
    });

    // Sort by score (descending), preserving the source's createdAt order for ties
    // The source query already sorted by createdAt DESC, so originalIndex reflects that order
    postsWithScores.sort((a, b) => {
      const scoreDiff = b.score - a.score;
      if (Math.abs(scoreDiff) > 0.001) {
        return scoreDiff; // Significant score difference, use score
      }
      // Scores are very close or equal - preserve the query's createdAt order
      // Lower originalIndex = newer post (the query sorted created_at desc)
      return a.originalIndex - b.originalIndex;
    });

    // CRITICAL: Attach finalScore and ranking explanation to each post for later reuse
    // This avoids expensive recalculation during cursor filtering
    // Performance optimization: saves ~60-100ms per request for large feeds
    postsWithScores.forEach(({ post, score }) => {
      post.finalScore = score;
      post.rankingExplanation = explainRanking(post);
    });

    // Record ranking metrics
    const rankingDuration = Date.now() - rankingStartTime;
    metrics.recordLatency('feed_ranking_duration_ms', rankingDuration);
    metrics.setGauge('feed_ranking_posts_processed', posts.length);

    // Return ranked posts with scores attached
    return postsWithScores.map((item) => item.post);
  }
}

export const feedRankingService = new FeedRankingService();
