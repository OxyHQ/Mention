/**
 * Feed Engine — module + definition types.
 *
 * The composable feed engine expresses every feed as a {@link FeedDefinition}: a
 * list of toggleable, parameterized {@link FeedModule}s (sources, signals,
 * filters) executed by a single generic engine. This replaces the bespoke
 * per-feed `FeedAPI` classes; each module WRAPS the pre-existing candidate-source
 * / ranking / tuner code (it does NOT reimplement it), so behavior — especially
 * For You ranking — is preserved.
 */

import type { HydratedPost, SlicedFeedResponse } from '@mention/shared-types';
import type { ChronoAnchor } from '../../../utils/chronoCursor';
import type { readerInterests } from '../recommendation/interests';
import type { FeedContext } from '../FeedAPI';
import type { PostRecord } from '../../../db/posts/postRecord';
import type { OxyClient } from '../../../utils/privacyHelpers';
import type { CachedUserSummary } from '../../../services/accounts/userSummaryCache';
import type { VideoDurationBand } from '../../../services/watch/videoSignals';
import type { VideoFeedOrientation } from '../../../utils/feedQueryBuilder';

/**
 * A candidate post as returned by a source, before hydration.
 *
 * It IS a {@link PostRecord} — the one assembled shape `db/posts/postRepository`
 * produces — plus the engine's own bookkeeping fields. That identity is the
 * point: a second post shape assembled by a second module is exactly what the
 * migration contract forbids, and it is how two readers end up disagreeing about
 * whether `federation` is absent or present-and-empty (a question three separate
 * predicates key on).
 *
 * The bookkeeping fields below live on the CANDIDATE only and must never leak
 * into the hydrated {@link HydratedPost} — hydration builds a fresh DTO.
 */
export type CandidatePost = PostRecord & {
  friendEngagementCount?: number;
  /** Matched an accepted author through the viewer's bell subscriptions. */
  activitySubscriptionMatch?: boolean;
  activitySubscriptionAuthorIds?: string[];
  /** Pre-scored sources (e.g. Explore's aggregation) attach the ranked score. */
  finalScore?: number;
  /**
   * The engagement-sorted popular sources attach the score they sorted on, so
   * the caller can mint a keyset cursor on the SAME axis. Without it a popular
   * page can only be continued by id, which is not the axis it is ordered by.
   */
  engagementScore?: number;
  /** Ordered sources (Saved, Author-likes) attach the next-page cursor token. */
  _feedCursor?: string;
  /**
   * DISCOVERY marker. Stamped `true` by the engine on candidates that came from
   * a NON-trusted source, regardless of whether discovery filters are enabled.
   * This records origin, not a quality verdict; share selection and discovery-
   * scoped ranking signals read it even when quality gates are disabled.
   */
  _discovery?: boolean;
  /** Candidate currently supplied only by public followed-actor activity. */
  _socialOnly?: boolean;
  /**
   * A SHELL's primary body, read by the recommendation screen and compared by page
   * variety (`mtn/feed/recommendation`). An assembled candidate carries its own.
   */
  _recommendationText?: string;
  /** Normalized evidence for this request only. Never written to the post. */
  _recommendationTopics?: string[];
  /** Rank multiplier the recommendation screen gave a stranger's post, below 1. */
  _qualityWeight?: number;
  /** Relevance to the currently opened Watch video, available only in its suggestions. */
  _watchRelatedness?: number;
  /** Duration band of the Watch anchor video when `relatedTo` is active. */
  _watchAnchorDurationBand?: VideoDurationBand;
  /**
   * SHELL marker. Stamped `true` by a source (today, only For You's lanes —
   * see `assembleShellRecords` / `forYouCandidateSources.ts`) whose `posts` row
   * was mapped straight to a `PostRecord` WITHOUT its child tables: `authorship`
   * and `mentions` are `[]`, and the child-table halves of `content`
   * (media/variants/attachments/sources) and `postClassification` (`topicRefs`)
   * are absent. `PostHydrationService.hydrateSlices` resolves every candidate
   * still carrying this flag to its full record — via one batched
   * `loadPostRecords` — right before hydration, so the 9-table join is paid for
   * exactly once, for exactly the page that survives ranking/dedup/slicing.
   */
  _unassembled?: boolean;
};

export type ModuleKind = 'source' | 'signal' | 'filter';

/**
 * DISCOVERY-GATE A/B bucket (Phase 7). A viewer is deterministically assigned to
 * exactly one bucket by hashing their `oxyUserId` when the experiment env flag is
 * on. `gate-on` viewers get the For You discovery gate ENFORCED; `gate-off`
 * viewers get it MEASURED-ONLY (rejections counted, nothing dropped), so the two
 * cohorts' skip-rate / report-rate / engagement-per-impression can be compared
 * offline (the bucket is recomputable from the id). See `discoveryGateExperiment`.
 */
export type DiscoveryGateBucket = 'gate-on' | 'gate-off';

/**
 * The per-request execution context threaded through every module. Extends the
 * shared {@link FeedContext} with the engine-populated fields the modules read
 * (viewer mutuals, resolved seen-post ids, the raw cursor, and the page limit).
 */
export interface FeedEngineContext extends FeedContext {
  /** Chronological merges advance all participating sources on the same boundary. */
  chronological?: boolean;
  /** Resolved once per request, including the fallback and pending pool. */
  readerInterests?: ReturnType<typeof readerInterests>;
  /** Report where a bounded chronological read stopped short of exhaustion. */
  onScanLimit?: (through: ChronoAnchor) => void;
  /** Bounded server-side pagination supplies per-source progress. */
  paginationSession?: boolean;
  /**
   * Authenticated request-scoped client for viewer-private Oxy endpoints.
   * Deliberately separate from `oxyClient`, which may be a service/runtime
   * fallback suitable for graph reads but not blocks/restrictions.
   */
  privacyOxyClient?: OxyClient;
  /**
   * The viewer's following list could not be read from Oxy, so `followingIds` is
   * empty because the read failed, not because the viewer follows nobody. A feed
   * built from that list must not answer "no posts" then; a feed that merely uses
   * it to rank may go on. The controller refuses the former with a 503.
   */
  socialGraphUnavailable?: boolean;
  /** Viewer's mutual-follow author ids. Populated only for definitions that use the `mutuals` source. */
  mutualIds?: string[];
  /**
   * Viewer's friends-of-friends author ids (accounts the viewer's follows follow,
   * excluding the viewer's own follows + self). Populated by the controller ONLY
   * for the `friends_of_friends` descriptor, via the Oxy follows-of-follows
   * endpoint, so no other feed pays for it.
   */
  fofIds?: string[];
  /**
   * The viewer's seen post ids (resolved by the engine for `seenPosts`
   * definitions). Sources exclude these; the engine marks emitted posts seen.
   */
  seenPostIds?: string[];
  /**
   * Seen ids (or other public tabs' first-page ids for anonymous variety), started by the controller alongside the context
   * load so the engine does not pay for it as a serial round trip of its own.
   * Never rejects (`FeedSeenPostsService` falls back to memory).
   */
  seenPostIdsPrefetch?: Promise<string[]>;
  /** The raw request cursor, forwarded so cursor-aware sources can page. */
  cursor?: string;
  /**
   * Stable millisecond timestamp used by pre-scored ranked sources for every
   * page in one pagination session. The engine initializes it on page one and
   * restores it from the versioned score cursor thereafter.
   */
  rankingAsOf?: number;
  /** The resolved page limit, so ordered/pre-scored sources can size their fetch. */
  pageLimit?: number;
  /**
   * Optional videos-feed filters parsed from query params (`orientation`, `minDuration`).
   * Applied by {@link FeedQueryBuilder.buildVideosQuery} — reads persisted media fields only.
   */
  videoFilters?: {
    orientation?: VideoFeedOrientation;
    minDurationSec?: number;
    /** Readable Watch anchor; the contextual shelf does not paginate. */
    relatedTo?: string;
  };
  /**
   * DISCOVERY-GATE A/B bucket for this viewer (Phase 7). Resolved by the feed
   * controller for For You and Explore when `DISCOVERY_GATE_ROLLOUT=experiment`;
   * otherwise absent. `gate-off` forces the gate
   * into measure-only mode for this viewer (rejections counted, never dropped)
   * while `gate-on` enforces it. Anonymous viewers remain measure-only during
   * the experiment because they have no stable account id to bucket.
   */
  discoveryGateBucket?: DiscoveryGateBucket;
  /**
   * Author identity for the MERGED candidate pool, resolved ONCE per request by
   * {@link FeedEngine.gatherPool} — one batched Redis read plus a single bulk Oxy
   * fetch for the misses — and only when the running definition actually contains
   * a filter that declares {@link FilterModule.needsAuthor}. Handed on to
   * `rankPosts`, which would otherwise resolve the SAME set one step later, so a
   * ranked request still pays for exactly one resolution.
   *
   * ABSENT NEVER MEANS "no author". An absent map (resolution skipped, or failed)
   * and an absent entry (an id Oxy could not resolve) are both UNKNOWN, and every
   * reader must treat unknown as NEUTRAL — the same contract `readTrustedScores`
   * gives the classification gates. A filter that rejects on absence would empty
   * every feed the moment Oxy is unreachable.
   */
  authorSummaries?: ReadonlyMap<string, CachedUserSummary>;
  /**
   * {@link FeedContext.followingIds} as a set, built once per request by the
   * engine. Filters that ask "does the viewer follow this author" run per
   * CANDIDATE, and a linear scan of a follow list that can run to thousands, once
   * per candidate in a pool of 150, is the kind of cost that only shows up on the
   * accounts that follow the most people.
   */
  followingIdSet?: ReadonlySet<string>;
  /** Dominant video duration band inferred from `watch_history` for `videoDurationMatch`. */
  preferredVideoDurationBand?: VideoDurationBand;
  /** Duration band of the active Watch `relatedTo` anchor video. */
  watchAnchorDurationBand?: VideoDurationBand;
  /** Topic slugs/names inferred from the viewer's `watch_history`. */
  watchedVideoTopics?: ReadonlyMap<string, number>;
  /** Recent engaged video IDs from `watch_history` used as co-watch seeds. */
  coWatchSeedIds?: readonly string[];
}

export interface SourceModule {
  /** Source keyset axis; otherwise chronological or exclusion-based. */
  pagination?: 'score' | 'popular';
  id: string;
  kind: 'source';
  /**
   * Whether a user may enable this source in a custom feed. Viewer-relative
   * sources (following / mutuals / saved / authored) are `false`.
   */
  userComposable: boolean;
  /**
   * TRUSTED-lane marker (Phase 4a). A trusted source draws from the viewer's OWN
   * chosen graph (following / subscribed lists / affinity), so its candidates are
   * NEVER subjected to the discovery gate (`FeedDefinition.discoveryFilters`) nor
   * marked `_discovery`. Absent/`false` = a DISCOVERY source (topics / language /
   * region / trending / global), whose candidates are marked by origin and are
   * additionally gated when the definition enables discovery filters.
   */
  trusted?: boolean;
  /**
   * A trusted lane that also offers authors the viewer never chose (affinity adds
   * authors who merely post about what the viewer reads). It skips the discovery
   * gate, but its candidates still answer to the recommendation screen unless the
   * viewer chose their author.
   */
  recommendsUnchosen?: boolean;
  /**
   * The source serves a page the reader opened on purpose — an author's own
   * profile tabs (`authored`) or their saved posts (`saved`) — where a post's
   * audience languages never hide it, as a direct link never does. A feed made
   * only of such sources skips the engine's audience check; every other feed
   * applies it to every candidate (`feedLanguage.ts`).
   */
  audienceExempt?: boolean;
  gather(
    ctx: FeedEngineContext,
    params: Record<string, unknown>,
    cap: number,
  ): Promise<CandidatePost[]>;
}

export interface SignalModule {
  /** False for preset-only signals whose context is not loaded by custom feeds. */
  userComposable?: boolean;
  id: string;
  kind: 'signal';
  /**
   * The `FeedRankingService.rankPosts` weight key this signal maps onto. In
   * Phase 1 signals are represented as weight keys the engine forwards to
   * ranking (enable/disable = include/omit the weight); no new scoring code.
   */
  weightKey?: string;
}

export interface FilterModule {
  id: string;
  kind: 'filter';
  /**
   * Whether a user may enable this filter in a custom feed (surfaced in the
   * Phase 3 builder). Internal pipeline filters (safety / language / mute-block)
   * leave this unset. Undefined is treated as "not user-composable".
   */
  userComposable?: boolean;
  /**
   * There is deliberately no query `clause` on a `FilterModule`: filters are
   * applied exclusively through `keep()` on the merged candidate pool. A clause
   * nothing evaluates is strictly worse than none: a reader would reasonably
   * assume the filter is pushed down to SQL when it is not. A filter that should narrow the QUERY
   * belongs in the source's own predicate, where it is visibly wired up.
   */
  /**
   * Whether `keep()` reads {@link FeedEngineContext.authorSummaries}.
   *
   * The engine runs author-aware filters in a SECOND pass over the already-merged
   * pool, after resolving its authors in one batch, and skips that resolution
   * entirely when no enabled filter declares this. It stays a plain flag rather
   * than a second module KIND because `keep()` itself does not change: the author
   * arrives on the context like every other per-request fact, so the registry, the
   * builder catalog and the offline eval harness all keep the shape they have.
   */
  needsAuthor?: boolean;
  /** Requires persisted rendition/media evidence before evaluating a shell. */
  needsTextMedia?: boolean;
  /** Additional content evidence needed only by cited-link or alt-text filters. */
  needsSources?: boolean;
  needsVariantAlt?: boolean;
  /** Optional in-memory predicate applied to the merged candidate pool. */
  keep?(post: CandidatePost, ctx: FeedEngineContext, params: Record<string, unknown>): boolean;
}

export type FeedModule = SourceModule | SignalModule | FilterModule;

export interface ModuleRef {
  module: string;
  enabled: boolean;
  params?: Record<string, unknown>;
  weight?: number;
}

/**
 * Internal engine execution profile. NOT part of the user-facing custom-feed
 * builder surface — it encodes the per-feed pipeline behaviors the bespoke
 * `FeedAPI` classes hard-coded (reply-context injection, hydration depth,
 * seen-post de-prioritization, never-blank fallback, ordered/no-slice item
 * feeds, pre-scored sources). Every field is optional and defaults to the safe /
 * common value.
 */
export interface FeedExecution {
  /** Mix whole slices within this preset's candidate window. */
  mixWindow?: boolean;
  /** Preserve ranked deferrals and source progress in Redis for this surface. */
  sessionPagination?: boolean;
  /** Enable self-thread grouping during slicing. Default `true`. */
  threadGrouping?: boolean;
  /** Inject reply-context parent slices. Default `false`. */
  replyContext?: boolean;
  /** Hydration depth; `1` embeds boosted/quoted originals (required for boosts). Default `0`. */
  hydrateMaxDepth?: 0 | 1;
  /**
   * Chronological fetch size multiplier: fetch `ceil(limit * multiplier)` posts
   * (plus one overfetch). Default `1` (i.e. `limit`). Following uses `1.5`.
   */
  overfetchMultiplier?: number;
  /**
   * Ranked feeds only: resolve + exclude the viewer's seen post ids and mark
   * emitted posts seen (For You / Videos / Media). Default `false`.
   */
  seenPosts?: boolean;
  /** Ranked personalized feeds: fall back to popular when the pool empties. Default `false`. */
  neverBlank?: boolean;
  /**
   * Source id serving the engagement-sorted popular fallback for the anonymous +
   * never-blank paths (For You / Videos / Media). When unset, ranked feeds have
   * no popular fallback (Explore serves anonymous via its own neutral-relevance
   * source).
   */
  popularFallback?: string;
  /** Anonymous readers rank the primary source first, then continue into popular. Default false. */
  anonymousRankedFirst?: boolean;
  /**
   * Hard ceiling on the merged (deduped) candidate pool, applied during the
   * merge (For You uses `MtnConfig.feed.candidateSources.maxPool`). Unset =
   * single-source feeds rely on the source's own fetch limit (no engine cap).
   */
  maxPool?: number;
  /**
   * "Ordered" feeds (Saved, Author-likes): the source returns the page's
   * candidates already in order (stamping `_feedCursor` on the last one when more
   * pages exist). The engine skips ranking + slicing and hydrates flat items.
   * Default `false`.
   */
  ordered?: boolean;
  /** Saved feed: stamp `viewerState.isSaved` on every hydrated item. Default `false`. */
  markSaved?: boolean;
  /**
   * Ranked feeds whose single source already computed + sorted `finalScore`
   * (Explore's aggregation): skip `rankPosts`, sort by the source score, and let
   * the source apply the cursor. Default `false`.
   */
  preScored?: boolean;
  /**
   * Maximum preferred discovery share (0..1) of a ranked session page, measured
   * from its anchors' `_discovery` origin markers. Joint page selection preserves
   * deferred candidates independently of source progress. Author diversity takes
   * priority when a concentrated trusted pool cannot satisfy the trusted floor;
   * discovery then fills the page. Unset means no share preference. The stateless
   * degradation path only reorders its fixed score window to avoid cursor loss.
   */
  maxDiscoveryShare?: number;
  /**
   * This surface recommends posts the reader did not choose: strangers' posts are
   * screened (`mtn/feed/recommendation`), and anonymous and popular-fallback pages
   * are varied. `variedForEveryone` varies every page, for a surface that is
   * discovery through and through. Switched off as a whole by
   * `MtnConfig.feed.recommendationQuality.enabled`.
   */
  recommendation?: { variedForEveryone?: boolean };
  /**
   * Alternate portrait and landscape posts on a page (the photos feed), reading
   * each post's first photo (`mtn/feed/photos.ts`). It reorders and never drops:
   * a ranked session orders its whole pool this way before choosing the page; the
   * stateless path only reorders within its fixed score window, so its cursor
   * stays a prefix of the score order. Default `false`.
   */
  orientationMix?: boolean;
}

/** The two execution modes a feed definition can run in. */
export type FeedDefinitionMode = 'ranked' | 'chronological';

/**
 * The persisted subset of a {@link FeedDefinition}: the composable module lists
 * the engine runs. `id`/`title` are NOT stored with it — they live on the custom
 * feed row itself and are re-attached when the definition is resolved.
 *
 * Typed off `FeedDefinition` so the stored shape can never drift from the one
 * the engine executes.
 */
export type StoredFeedDefinition = Pick<FeedDefinition, 'mode' | 'sources' | 'signals' | 'filters'>;

export interface FeedDefinition {
  id: string;
  title: string;
  mode: FeedDefinitionMode;
  sources: ModuleRef[];
  signals: ModuleRef[];
  filters: ModuleRef[];
  /**
   * DISCOVERY GATE (Phase 4a) — filters applied ONLY to candidates from
   * NON-trusted (discovery) sources, on top of the always-applied {@link filters}.
   * A candidate that also appears in a TRUSTED lane is inserted as the trusted
   * copy first (source order + `_id` dedup), so followed/affinity authors are
   * never gated. `DISCOVERY_GATE_ROLLOUT=shadow` evaluates and counts without
   * dropping. For You and Explore declare this; other feeds leave it unset.
   */
  discoveryFilters?: ModuleRef[];
  /** Internal engine execution profile (see {@link FeedExecution}). */
  execution?: FeedExecution;
}

export type FeedEngineResult = SlicedFeedResponse;
export type { HydratedPost };
