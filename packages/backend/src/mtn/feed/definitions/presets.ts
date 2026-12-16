/**
 * Built-in feed definitions.
 *
 * Each preset (and parameterized template) expresses a pre-existing feed as a
 * {@link FeedDefinition} over the wrapped source/signal/filter modules. The
 * `execution` profile carries the per-feed pipeline knobs the bespoke `FeedAPI`
 * classes hard-coded, so the engine reproduces their behavior exactly.
 */

import { isTopicSlug } from '../../../services/moderation/contentClassification/taxonomy';
import { topicName } from '../../../services/topics/topicNames';
import { MtnConfig } from '@mention/shared-types';
import type { AuthorFeedFilter, AuthorVideoSort } from '@mention/shared-types';

/** How a trend's posts are ordered: newest first, or ranked by engagement. */
export type TrendSort = 'latest' | 'top';
import { WEIGHTED_TOPIC_AFFINITY } from '../../../services/feed/ranking/signalContext';
import type { FeedDefinition, ModuleRef } from '../engine/types';

function enabled(module: string, params?: Record<string, unknown>): ModuleRef {
  return params ? { module, enabled: true, params } : { module, enabled: true };
}

/** The full ranking-signal catalog (declarative; `rankPosts` composes them all). */
const ALL_RANKING_SIGNALS: ModuleRef[] = [
  'engagement',
  'recency',
  'authorRelationship',
  'authorAuthority',
  'personalization',
  'quality',
  'trendingVelocity',
  'timeOfDay',
  'diversity',
].map((id) => enabled(id));

/**
 * Phase 2b signals enabled on For You / Videos. A change is a change to this list.
 *
 * PHASE 5 — the default subset activates the useful, conservative, bounded
 * Phase 2b signals for For You:
 *   - `penalizeSeen`            — soft-downrank already-seen posts.
 *   - `coldStartBoost`          — surface fresh posts / low-follower authors.
 *   - `socialProof`            — lift posts the viewer's network engaged (needs `ctx.mutualIds`).
 *   - `noveltyBoost`           — exploration lift for novel-topic posts.
 *   - `verifiedBoost`          — small lift for verified authors (uses pre-rank `verified`).
 *   - `localBoost` (Phase 4d)   — modest first-party lift.
 *   - `languageMismatchPenalty` (Phase 4c) — off-language DISCOVERY downrank.
 *   - `starterPackBoost`        — bounded lift for authors OTHER people curated into
 *                                 starter packs that newcomers actually used. Costs
 *                                 no extra query (the score rides the cached author
 *                                 summary) and never penalizes, so it is safe ON by
 *                                 default.
 * `mediaBoost` and `dwellTime` stay OUT of the default: each is a strong
 * surface-shaping nudge better reserved for deliberate tuning/A-B.
 */
const PHASE2B_DEFAULT_SIGNAL_IDS = [
  'penalizeSeen',
  'coldStartBoost',
  'socialProof',
  'noveltyBoost',
  'verifiedBoost',
  'localBoost',
  'languageMismatchPenalty',
  'starterPackBoost',
] as const;

/** The Phase 2b signals For You and Videos run: the Phase 5 default subset. */
export function resolvePhase2bSignals(): ModuleRef[] {
  return PHASE2B_DEFAULT_SIGNAL_IDS.map((id) => enabled(id));
}

/** Ranking signals shared by the personalized For You and Videos presets. */
function buildPresetRankingSignals(): ModuleRef[] {
  return [...ALL_RANKING_SIGNALS, ...resolvePhase2bSignals(), enabled(WEIGHTED_TOPIC_AFFINITY)];
}

/**
 * The For You DISCOVERY GATE (Phase 4b/4B) — hard filters applied ONLY to
 * candidates from non-trusted (discovery) lanes. Reused primitives + the
 * objective-junk gates + a per-user quality floor:
 *   - `minLength`       — a crude text floor (`discoveryGate.minTextLength`).
 *   - `lowEffortGate`   — emoji/shortcode-only + trusted spam/quality breach.
 *   - `nativeEngagement`— native-engagement floor OR viewer-interest match.
 *   - `minQuality`      — trusted-quality floor; NEUTRAL by default (opt-in via
 *                         `feedTuning.forYou.minQuality`), so it changes nothing
 *                         unless a viewer sets a threshold in For You settings.
 * Each reads its thresholds from `MtnConfig.feed.discoveryGate`; the opaque
 * `viewerGateTuning` marker param lets these modules layer the viewer's
 * `feedTuning.forYou` overrides ON TOP of the config defaults (Phase 4B) while the
 * definition stays STATIC — a custom feed reusing the same module never carries
 * the marker, so it never reads For You tuning.
 */
const DISCOVERY_GATE_MODULE_IDS = [
  'minLength',
  'lowEffortGate',
  'nativeEngagement',
  'minQuality',
  'noContentWarning',
] as const;

/**
 * The RECOMMENDATION-HYGIENE subset, for Trending / Videos / Media.
 *
 * Those three are single-source and narrow by construction: Trending IS the
 * high-engagement tail, Videos IS every video. Imposing For You's engagement
 * floor, length floor and quality floor on them would not make them cleaner, it
 * would make them something else — a trending list that hides what is trending.
 * What DOES belong on them is the part that is about recommending rather than
 * ranking: Mention should not put a post behind a content warning in front of a
 * reader who never asked for its author.
 */
const RECOMMENDATION_GATE_MODULE_IDS = ['noContentWarning'] as const;

/**
 * Build a single gate ModuleRef. Every gate ref carries the opaque
 * `viewerGateTuning: true` marker so its filter module reads the reader's
 * per-viewer `feedTuning.forYou` overrides (see `gateTuning` in
 * `engine/filters`); `minLength` additionally injects its threshold from config.
 *
 * The marker used to be called `forYouGate`, which had stopped being true well
 * before this change: `exploreDefinition` calls `resolveDiscoveryGate()`
 * unmodified, so Discover has always read the same per-viewer tuning. The name
 * now says what the flag does — "this ref honors the reader's gate settings" —
 * which is what every gated surface needs it to mean. It is stamped by this
 * builder and never persisted, so the rename touches no stored definition, no
 * migration and no wire contract; `ForYouFeedTuning`, the `tuning*` columns and
 * `GET/PUT /feed/tuning` deliberately keep their names, because those ARE the
 * wire contract.
 */
function discoveryGateModule(id: string): ModuleRef {
  if (id === 'minLength') {
    return enabled('minLength', {
      minLength: MtnConfig.feed.discoveryGate.minTextLength,
      viewerGateTuning: true,
    });
  }
  return enabled(id, { viewerGateTuning: true });
}

/**
 * Resolve the For You discovery-gate filters (mirror of
 * {@link resolvePhase2bSignals}). The gate is fully bypassed when the config
 * master switch `discoveryGate.enabled` is off.
 *
 * The gate is `getDiscoveryGateRolloutMode()` in the engine: it measures
 * (`shadow`), experiments, or enforces the resolved gate (see
 * `FeedEngine.gatherPool`).
 */
export function resolveDiscoveryGate(): ModuleRef[] {
  return resolveGateProfile(DISCOVERY_GATE_MODULE_IDS);
}

/**
 * The Trending / Videos / Media gate — {@link RECOMMENDATION_GATE_MODULE_IDS},
 * resolved through the SAME config master switch as the full gate.
 */
export function resolveRecommendationGate(): ModuleRef[] {
  return resolveGateProfile(RECOMMENDATION_GATE_MODULE_IDS);
}

/**
 * The shared body of both gate profiles: the config master switch, then the
 * profile's own modules.
 */
function resolveGateProfile(profile: readonly string[]): ModuleRef[] {
  if (MtnConfig.feed.discoveryGate.enabled !== true) {
    return [];
  }
  return profile.map(discoveryGateModule);
}

/** Public candidates can be mixed with a reader's private sources before ranking. */
function publicDiscoverySources(): ModuleRef[] {
  return [enabled('trending'), enabled('globalDiscovery')];
}

function engagementAndRecency(): ModuleRef[] {
  return [enabled('engagement'), enabled('recency')];
}

/**
 * For You — ranked, multi-source. Sources are listed in the exact merge order of
 * `gatherForYouCandidates` (following, subscribed lists, affinity, topics,
 * region, trending, global) so the engine merge reproduces it. The `safety`
 * filter provides the merged-pool SFW guard; the discovery lanes apply their own
 * query-level safety AND the reader-language predicate internally
 * (`withDiscoveryGuards`).
 *
 * There is no `language` source. Language is not a lane that ADDS in-language
 * posts — that could never stop the other lanes from filling the pool with posts
 * the reader cannot read — it is a PREDICATE on every discovery lane. See
 * `feedLanguage.ts`.
 */
export const forYouDefinition: FeedDefinition = {
  id: 'for_you',
  title: 'For You',
  mode: 'ranked',
  sources: [
    enabled('activitySubscriptions'),
    enabled('following'),
    enabled('lists'),
    enabled('affinity'),
    enabled('friendsEngaged', { discovery: true }),
    enabled('topic'),
    enabled('region'),
    ...publicDiscoverySources(),
  ],
  signals: [...buildPresetRankingSignals(), enabled('activitySubscriptionBoost')],
  filters: [enabled('safety')],
  // Phase 4: the discovery gate applies ONLY to non-trusted lanes. `filters` stays
  // `[safety]` (always-on, every lane); the gate goes here so following/affinity/
  // lists are never gated. Rollout mode is resolved dynamically by the engine.
  discoveryFilters: resolveDiscoveryGate(),
  execution: {
    mixWindow: true,
    sessionPagination: true,
    maxPool: MtnConfig.feed.candidateSources.maxPool,
    seenPosts: true,
    neverBlank: true,
    popularFallback: 'popular',
    replyContext: true,
    threadGrouping: true,
    hydrateMaxDepth: 0,
    // Phase 5: cap the discovery SHARE of a rendered page. `capDiscoveryShare`
    // DEFERS (never drops — same contract as `diversifyByAuthor`) discovery-origin
    // slices above `floor(maxDiscoveryShare · limit)` to the page tail, so trusted
    // (following/affinity/lists) content keeps a floor. On a thin follow graph the
    // cap is unmet and discovery backfills; `neverBlank` + popular fallback intact.
    maxDiscoveryShare: MtnConfig.feed.forYou.maxDiscoveryShare,
    recommendation: {},
  },
};

/**
 * Start anonymous home with a fresh and a high-engagement lane. Both have
 * indexed, bounded reads. Popular can widen the time window when these run out.
 * Never ask for personalized candidates or reserve slots for a missing graph.
 */
export const publicForYouDefinition: FeedDefinition = {
  ...forYouDefinition,
  sources: publicDiscoverySources(),
  signals: engagementAndRecency(),
  execution: {
    ...forYouDefinition.execution,
    anonymousRankedFirst: true,
    seenPosts: false,
    maxDiscoveryShare: undefined,
  },
};

/** Social timelines differ in membership, sensitive-content policy and hydration. */
function socialTimeline(
  id: string,
  title: string,
  source: ModuleRef,
  options: {
    allowViewerPreference?: true;
    hydrateMaxDepth: 0 | 1;
    overfetchMultiplier?: number;
    mixWindow?: true;
  },
): FeedDefinition {
  return {
    id,
    title,
    mode: 'chronological',
    sources: [source],
    signals: [],
    filters: [
      options.allowViewerPreference
        ? enabled('safety', { allowViewerPreference: true })
        : enabled('safety'),
    ],
    execution: {
      threadGrouping: true,
      replyContext: true,
      hydrateMaxDepth: options.hydrateMaxDepth,
      overfetchMultiplier: options.overfetchMultiplier,
      ...(options.mixWindow ? { mixWindow: true } : {}),
    },
  };
}

export const followingDefinition = socialTimeline(
  'following',
  'Following',
  enabled('following', { timeline: true }),
  {
    allowViewerPreference: true,
    overfetchMultiplier: MtnConfig.feed.sliceOverfetchMultiplier,
    hydrateMaxDepth: 0,
  },
);

/** Same subscription boundary as Following, with explicit relevance ordering. */
export const rankedFollowingDefinition: FeedDefinition = {
  ...followingDefinition,
  mode: 'ranked',
  signals: ALL_RANKING_SIGNALS,
  execution: { ...followingDefinition.execution, sessionPagination: true, mixWindow: true },
};

/** Direct follows only — the contract promised by the Android Following widget. */
export const directFollowingDefinition: FeedDefinition = {
  ...followingDefinition,
  id: 'following_direct',
  sources: [enabled('following', { timeline: true, directOnly: true })],
};

/**
 * Subscriptions — the Following timeline's videos, newest first: the same subscription boundary
 * (follows, subscribed lists, followed communities), only top-level posts carrying a video. The
 * source narrows in SQL so a page is not spent on posts the filter would drop; the filter stays as
 * the declared intent and catches a video carried only by a rendition.
 */
export const followingVideosDefinition: FeedDefinition = {
  ...followingDefinition,
  id: 'following_videos',
  title: 'Subscriptions',
  sources: [enabled('following', { timeline: true, videoOnly: true })],
  filters: [...followingDefinition.filters, enabled('videoOnly')],
  execution: {
    ...followingDefinition.execution,
    replyContext: false,
    threadGrouping: false,
  },
};

/**
 * Discover (Explore) — pre-scored engagement×recency×relevance discovery
 * aggregation.
 *
 * Language-filtered, like every other algorithmic surface. It was exempt at
 * first, on the reasoning that Discover is the open window on the whole network.
 * Production disagreed: measured 2026-09-05, an anonymous Discover page came back
 * 56% `ja` from zero-engagement misskey.io/fedibird.com posts riding pure
 * recency. An open window onto one language nobody asked for is not discovery.
 * The in-language relevance BOOST (`resolveExploreRelevance`) still orders within
 * what survives.
 *
 * Its problem is JUNK, and it had no floor at all: `safety` drops sensitive posts
 * and nothing else, so emoji-only posts, link-only news bots and RSS mirrors
 * ranked on engagement like anything else. It now runs the SAME discovery gate
 * For You does. `exploreSource` is not `trusted`, and `FeedEngine.gatherPool`
 * runs for pre-scored feeds too, so this needs no new machinery — and it inherits
 * the gate's shadow flag, so it measures before it filters.
 */
export const exploreDefinition: FeedDefinition = {
  id: 'explore',
  title: 'Discover',
  mode: 'ranked',
  sources: [enabled('explore')],
  signals: engagementAndRecency(),
  filters: [enabled('safety')],
  discoveryFilters: resolveDiscoveryGate(),
  execution: {
    mixWindow: true,
    sessionPagination: true,
    preScored: true,
    threadGrouping: true,
    replyContext: false,
    hydrateMaxDepth: 0,
    recommendation: { variedForEveryone: true },
  },
};

/** Videos — ranked reels stream of video posts. */
export const videosDefinition: FeedDefinition = {
  id: 'videos',
  title: 'Videos',
  mode: 'ranked',
  sources: [enabled('videos', { includeTrending: true }), enabled('videoAffinity')],
  // The preset set PLUS `dwellTime`, `videoRetention`, `videoDurationMatch` and
  // `lowResolutionPenalty` for video-specific consumption quality. No
  // `portraitBoost`: each request reads one orientation's lane (Clips the tall
  // videos, Watch the wide ones), so a portrait preference has nothing left to
  // order.
  signals: [
    ...buildPresetRankingSignals(),
    enabled('dwellTime'),
    enabled('videoRetention'),
    enabled('videoDurationMatch'),
    enabled('lowResolutionPenalty'),
  ],
  // A GIF-like video (a loop, a converted GIF, a silent clip) is never
  // recommended: it plays inline in its post.
  filters: [enabled('safety'), enabled('notGifLikeVideo')],
  // Videos are discovery-origin candidates even if the quality gate is disabled.
  // Their language mismatch signal therefore remains independent of gate rollout;
  // the recommendation gate separately controls content-warning eligibility.
  discoveryFilters: resolveRecommendationGate(),
  execution: {
    sessionPagination: true,
    seenPosts: true,
    // Signed-out viewers use the same recent/engaged blend without
    // personal affinities. Reserve the all-time scan for exhausted windows.
    anonymousRankedFirst: true,
    mixWindow: true,
    popularFallback: 'popularVideos',
    // The reels screen auto-advances, so exhausting the unseen pool showed an EMPTY
    // reel rather than a feed that ran out — For You already falls back this way.
    // This is only safe now that the fallback paginates on its own sort axis and
    // passes the seen set through: before that, falling back here would have
    // replaced an empty feed with the same top-N videos on a loop, forever.
    neverBlank: true,
    threadGrouping: true,
    replyContext: false,
    hydrateMaxDepth: 0,
    recommendation: { variedForEveryone: true },
  },
};

/** Media — ranked stream of media posts. */
export const mediaDefinition: FeedDefinition = {
  id: 'media',
  title: 'Media',
  mode: 'ranked',
  sources: [enabled('media')],
  signals: ALL_RANKING_SIGNALS,
  filters: [enabled('safety')],
  discoveryFilters: resolveRecommendationGate(),
  execution: {
    sessionPagination: true,
    seenPosts: true,
    popularFallback: 'popularMedia',
    // Fresh media gets the same candidate/ranking path for signed-out readers.
    // The existing popular inventory remains available after primary exhaustion.
    anonymousRankedFirst: true,
    threadGrouping: true,
    replyContext: false,
    hydrateMaxDepth: 0,
    recommendation: {},
  },
};

/**
 * Photos — the TV screensaver's feed: trending photos for everyone, and for a
 * signed-in reader the photos of the accounts they follow, portrait and landscape
 * alternating. A photo is defined once, in `mtn/feed/photos.ts`.
 *
 * Both sources read public, sensitive-free posts only (`photoSources.ts`), and
 * `safety` carries no viewer preference: a screensaver shows a photo to whoever
 * is in the room. Blocked and muted authors are left out by the sources and again
 * by the endpoint.
 *
 * Not `seenPosts`: that set is shared with For You, Videos and Media, and a photo
 * that passed by on a screensaver has not been read. The session keeps a scroll
 * from repeating itself. No popular fallback: the trending pool widens its own
 * window until it has photos, so a first page is never blank, and a screensaver
 * that reaches the end starts again.
 */
export const photosDefinition: FeedDefinition = {
  id: 'photos',
  title: 'Photos',
  mode: 'ranked',
  sources: [enabled('followedPhotos'), enabled('trendingPhotos')],
  signals: [enabled('engagement'), enabled('recency'), enabled('authorRelationship')],
  filters: [enabled('safety'), enabled('photoOnly')],
  discoveryFilters: resolveRecommendationGate(),
  execution: {
    sessionPagination: true,
    threadGrouping: false,
    replyContext: false,
    hydrateMaxDepth: 0,
    recommendation: { variedForEveryone: true },
    orientationMix: true,
  },
};

/**
 * Photos for a signed-out reader: the trending photos alone. There are no follows
 * to read, and with one source a failed read answers 503 (and the anonymous cache
 * serves its last page) instead of an empty page kept for every signed-out reader.
 */
export const signedOutPhotosDefinition: FeedDefinition = {
  ...photosDefinition,
  sources: [enabled('trendingPhotos')],
};

/**
 * Trending — ranked engagement×recency over the engagement-sorted popular
 * source. Reuses the Phase 1 `popular` source (excludes boosts); `safety`
 * guards the merged pool.
 */
export const trendingDefinition: FeedDefinition = {
  id: 'trending',
  title: 'Trending',
  mode: 'ranked',
  sources: [enabled('popular'), enabled('globalDiscovery', { engagedOnly: true })],
  signals: engagementAndRecency(),
  filters: [enabled('safety')],
  discoveryFilters: resolveRecommendationGate(),
  execution: {
    mixWindow: true,
    sessionPagination: true,
    threadGrouping: true,
    replyContext: false,
    hydrateMaxDepth: 0,
    recommendation: { variedForEveryone: true },
  },
};

/**
 * Mutuals — chronological timeline of the viewer's mutual-follow authors.
 * Requires `ctx.mutualIds` (populated by the controller). Reply context + boost
 * hydration (`maxDepth:1`) so mutual replies/reposts render in full.
 */
export const mutualsDefinition = socialTimeline('mutuals', 'Mutuals', enabled('mutuals'), {
  mixWindow: true,
  allowViewerPreference: true,
  hydrateMaxDepth: 1,
});

/**
 * Popular with Friends — ranked feed of posts the viewer's follows engaged with
 * (the `friendsEngaged` source pre-orders by friend-engagement count; the engine
 * re-ranks with engagement×recency, so `preScored:false`). `maxDepth:1` embeds
 * quoted originals; `safety` guards the pool.
 */
export const friendsPopularDefinition: FeedDefinition = {
  id: 'friends_popular',
  title: 'Popular with Friends',
  mode: 'ranked',
  sources: [enabled('friendsEngaged')],
  signals: [enabled('friendEngagement'), enabled('recency')],
  filters: [enabled('safety')],
  execution: {
    mixWindow: true,
    sessionPagination: true,
    preScored: false,
    hydrateMaxDepth: 1,
    threadGrouping: true,
    replyContext: false,
    recommendation: {},
  },
};

/**
 * Friends of Friends — chronological timeline of posts by accounts the viewer's
 * follows follow (but the viewer does not). Requires `ctx.fofIds` (populated by
 * the controller via the Oxy follows-of-follows endpoint). Reply context + boost
 * hydration (`maxDepth:1`) so FoF replies/reposts render in full.
 */
export const friendsOfFriendsDefinition = socialTimeline(
  'friends_of_friends',
  'Friends of Friends',
  enabled('friendsOfFriends'),
  { hydrateMaxDepth: 1, mixWindow: true },
);

/** Saved — the viewer's bookmarks, in bookmark order (ordered, items-only). */
export const savedDefinition: FeedDefinition = {
  id: 'saved',
  title: 'Saved',
  mode: 'chronological',
  sources: [enabled('saved')],
  signals: [],
  filters: [enabled('safety', { allowViewerPreference: true })],
  execution: {
    ordered: true,
    markSaved: true,
    hydrateMaxDepth: 0,
  },
};

/**
 * Saved videos — the viewer's bookmarks that carry a video, in bookmark order (a
 * TV's Saved). The source narrows in SQL; the filter stays as the declared intent.
 */
export const savedVideosDefinition: FeedDefinition = {
  ...savedDefinition,
  id: 'saved_videos',
  title: 'Saved videos',
  sources: [enabled('saved', { videoOnly: true })],
  filters: [...savedDefinition.filters, enabled('videoOnly')],
};

/**
 * Author feed (the profile feed) — a single author's
 * posts/replies/media/videos/boosts (chronological) or likes (ordered).
 *
 * `hydrateMaxDepth: 1` on every variant is load-bearing: a boost has an
 * intentionally empty body and renders from its embedded `boostOf` original,
 * which only depth 1 hydrates. Boosts appear on BOTH the posts tab (they are
 * top-level posts) and the boosts tab, and a liked post may itself be a boost.
 */
export function authorDefinition(
  authorId: string,
  filter: AuthorFeedFilter,
  videoSort: AuthorVideoSort = 'recent',
): FeedDefinition {
  // A channel's videos most viewed or oldest first: not the chronological keyset, so the source
  // returns each page in order with its own cursor (ordered, like likes).
  if (filter === 'videos' && videoSort !== 'recent') {
    return {
      id: `author|${authorId}|videos|${videoSort}`,
      title: 'Author',
      mode: 'chronological',
      sources: [enabled('authored', { authorId, filter, videoSort })],
      signals: [],
      filters: [],
      execution: { ordered: true, hydrateMaxDepth: 1 },
    };
  }
  const isLikes = filter === 'likes';
  const filters: ModuleRef[] =
    filter === 'media' ? [enabled('mediaOnly')] : filter === 'videos' ? [enabled('videoOnly')] : [];
  return {
    id: `author|${authorId}${filter === 'posts' ? '' : `|${filter}`}`,
    title: 'Author',
    mode: 'chronological',
    sources: [enabled('authored', { authorId, filter })],
    signals: [],
    filters,
    execution: isLikes
      ? { ordered: true, hydrateMaxDepth: 1 }
      : { threadGrouping: true, replyContext: false, hydrateMaxDepth: 1 },
  };
}

/**
 * The content-warning rule as an ALWAYS-ON filter, for the chronological
 * destinations (hashtag / trend / topic / lane).
 *
 * These have no trusted-lane notion to scope a gate by — a single source, no
 * ranking, no `discoveryFilters`. What scopes the rule is the predicate's own
 * followed-author exemption, which is why it can be listed flatly here. The
 * marker rides along so the reader's own toggle still governs it, exactly as on
 * the ranked surfaces: one setting, every surface it is stated to cover.
 *
 * Following, author, list and saved feeds deliberately do NOT carry it. The
 * reader chose those destinations outright, and on Following the rule would be a
 * no-op anyway.
 */
function contentWarningFilterRef(): ModuleRef {
  return discoveryGateModule('noContentWarning');
}

/** Hashtag feed — posts carrying a hashtag (chronological). */
export function hashtagDefinition(tag: string): FeedDefinition {
  const normalized = tag.toLowerCase();
  return {
    id: `hashtag|${normalized}`,
    title: `#${normalized}`,
    mode: 'chronological',
    sources: [enabled('keywords', { hashtags: [normalized] })],
    signals: [],
    filters: [enabled('safety'), contentWarningFilterRef()],
    execution: { threadGrouping: true, replyContext: false, hydrateMaxDepth: 0 },
  };
}

/**
 * Trend feed — the posts behind one trending term (chronological).
 *
 * This is what makes a trend a destination rather than a label. Pressing a trend
 * used to run a hashtag search, which found only the posts that spelled the term
 * with a `#` — a strict subset of what made it trend, and empty for a trend
 * detected purely from prose. The feed matches the term the same way detection
 * counted it.
 *
 * `title` is the raw term on purpose: the human label lives on the trend row and
 * the screen already has it, whereas this definition is reachable from a
 * descriptor alone and must not invent a name it cannot know.
 *
 * `top` ranks the same posts by engagement and recency, the signals the trending
 * feed already uses; `latest` (the default) is chronological.
 */
export function trendDefinition(term: string, sort: TrendSort = 'latest'): FeedDefinition {
  const normalized = term.toLowerCase();
  if (sort === 'top') {
    return {
      id: `trend|${normalized}|top`,
      title: normalized,
      mode: 'ranked',
      sources: [enabled('trendTerms', { term: normalized })],
      signals: engagementAndRecency(),
      filters: [enabled('safety'), contentWarningFilterRef()],
      execution: {
        sessionPagination: true,
        threadGrouping: true,
        replyContext: false,
        hydrateMaxDepth: 0,
      },
    };
  }
  return {
    id: `trend|${normalized}`,
    title: normalized,
    mode: 'chronological',
    sources: [enabled('trendTerms', { term: normalized })],
    signals: [],
    filters: [enabled('safety'), contentWarningFilterRef()],
    execution: { threadGrouping: true, replyContext: false, hydrateMaxDepth: 0 },
  };
}

/** Topic feed — posts classified under a topic slug (chronological). */
export function topicDefinition(slug: string): FeedDefinition {
  return {
    id: `topic|${slug}`,
    title: slug,
    mode: 'chronological',
    sources: [enabled('topic', { slug })],
    signals: [],
    filters: [enabled('safety'), contentWarningFilterRef()],
    // A known subject is a discovery page. Space publishers within its
    // fixed chronological window, keeping arbitrary registry feeds in order.
    execution: {
      threadGrouping: true,
      replyContext: false,
      hydrateMaxDepth: 0,
      mixWindow: isTopicSlug(topicName(slug)),
    },
  };
}

/**
 * Lane feed — ONE lane's own tab (chronological).
 *
 * `title` is deliberately not the lane's name: this definition is reachable from
 * a descriptor alone, the screen already has the name, and inventing one it
 * cannot know is how a stale label ends up on a renamed lane. Same reasoning as
 * {@link trendDefinition}.
 *
 * `hydrateMaxDepth: 0` — a lane holds original posts only (replies and boosts are
 * refused a lane at the write boundary), so there is no boost body to embed.
 */
export function laneDefinition(laneId: string): FeedDefinition {
  return {
    id: `lane|${laneId}`,
    title: 'Lane',
    mode: 'chronological',
    sources: [enabled('lane', { laneId })],
    signals: [],
    filters: [enabled('safety'), contentWarningFilterRef()],
    execution: { threadGrouping: true, replyContext: false, hydrateMaxDepth: 0 },
  };
}

/** List feed — posts from an AccountList's members (chronological). */
export function listDefinition(listId: string): FeedDefinition {
  return {
    id: `list|${listId}`,
    title: 'List',
    mode: 'chronological',
    sources: [enabled('lists', { listId })],
    signals: [],
    filters: [enabled('safety', { allowViewerPreference: true })],
    execution: { threadGrouping: true, replyContext: true, hydrateMaxDepth: 0 },
  };
}
