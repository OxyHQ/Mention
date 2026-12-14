import type { SafetyRequester } from '@oxy.so/contracts';
/**
 * FeedAPI Interface
 *
 * Unified interface for all feed sources. Every feed type implements this.
 * Replaces the IFeedStrategy interface.
 */

import type { FeedPostSlice, HydratedPost } from '@mention/shared-types';
import type { FeedDescriptor } from '@mention/shared-types';
import type { FeedTuning } from '@mention/shared-types';
import type {
  RankingUserBehavior,
  FeedRankingSettings,
} from '../../services/feed/ranking/signalContext';
import type { OxyClient } from '../../utils/privacyHelpers';
import type { RequestLanguages } from '../../utils/viewerLanguage';
import type { CatalogReader } from '../../services/watch/filmCatalog';
import type { FeedSettings } from '../../db/userProfile/userSettingsRecord';

export interface FeedAPIResponse {
  slices: FeedPostSlice[];
  items: HydratedPost[];
  nextCursor?: string;
  hasMore: boolean;
  totalCount: number;
}

export interface FeedFetchOptions {
  cursor?: string;
  limit: number;
}

export interface FeedContext {
  /** The authenticated viewer is a known adult eligible for paid promotion. */
  allowsPaidPromotion?: boolean;
  /** The requesting client draws the Boost amount; without it no paid weight applies. */
  rendersBoostAmount?: boolean;
  hideBoostedPosts?: boolean;
  safetyRequester?: SafetyRequester;
  /**
   * Who the reader is for the post gates that depend on their country: a `geo_restrict`
   * directive's countries and the film catalog's (`catalogReader`). Hydration reads it; absent
   * (no request behind the feed) it restricts nothing.
   */
  catalogReader?: CatalogReader;
  currentUserId?: string;
  followingIds?: string[];
  /** Mention-local profile bells; explicit interest, never follow authorization. */
  activitySubscribedAuthorIds?: string[];
  /**
   * The viewer's follower ids (accounts that follow the viewer), resolved ONCE
   * per feed request by `loadViewerFeedContext` alongside `followingIds`. Threaded
   * into `PostHydrationService` so hydration does NOT re-fetch `getUserFollowers`
   * from Oxy on the feed path (used there for reciprocal-relationship checks).
   * Absent for anonymous viewers.
   */
  followerIds?: string[];
  /** Existing request privacy union (blocks/mutes), used to expire stale ranked priority. */
  excludedAuthorIds?: readonly string[];
  /**
   * The viewer's Oxy privacy lists, resolved ONCE per feed request by the
   * controller's `UserPrivacyManager.loadPrivacyState` and threaded into
   * `PostHydrationService` for exactly the reason `followerIds` above is: without
   * it, hydration re-asks Oxy for both lists on every hydration call a page
   * makes, and a For You page hydrates more than once. Absent for anonymous
   * viewers, and both lists always travel together.
   */
  viewerPrivacy?: { blockedIds: readonly string[]; restrictedIds: readonly string[] };
  /**
   * Author ids from lists the viewer subscribes to. These are feed-inclusion
   * candidates only and MUST NOT be treated as follow relationships for
   * followers-only visibility checks.
   */
  subscribedListMemberIds?: string[];
  /**
   * The followed accounts that are COMMUNITIES (a subset of `followingIds`). The
   * Following feed serves their PUBLIC posts by `posts.community_oxy_user_id`:
   * a community's posts are written by its members, never by the community. A
   * community follow is feed-inclusion like a list, never followers-only access
   * to the members who wrote in it.
   */
  followedCommunityIds?: string[];
  userBehavior?: RankingUserBehavior;
  /** Explicit selections, separate from learned behaviour. */
  interestTags?: string[];
  feedSettings?: FeedRankingSettings & Partial<Pick<FeedSettings, 'following'>>;
  oxyClient?: OxyClient;
  /**
   * The viewer's DOMINANT learned coarse region (the highest-count
   * `userBehavior.preferredRegions` entry), resolved once by the controller via
   * `UserPreferenceService.getTopRegion`. Consumed as a BEST-EFFORT relevance
   * signal by the For You region candidate source and the authenticated Explore
   * relevance boost. Frequently `undefined` (post region is sparse), in which
   * case every region-conditional path is a strict no-op — never an error, never
   * an empty feed. Absent for anonymous viewers.
   */
  viewerRegion?: string;
  /**
   * Whether THIS viewer has opted in to seeing sensitive / NSFW content.
   * Defaults to `false` (safe-for-work) for anonymous viewers and on any load
   * failure — only an explicit stored `true` opts in.
   *
   * IT CHANGES NOTHING ON A FEED TODAY, and the previous version of this comment
   * claimed the opposite ("discovery surfaces do NOT exclude or zero sensitive
   * posts for this viewer"), which was never true of any request.
   *
   * `negativePenalty` does honour it — a sensitive post is not zeroed for an
   * opted-in viewer — but ranking never sees such a post: `safetyFilter` is
   * listed by every definition, runs in `gatherPool`, and states its own
   * contract as "Always drops sensitive posts — no viewer opt-in bypass". The
   * filter runs first, so the ranking branch is unreachable from a feed.
   *
   * The two are not both right, and making them agree is a PRODUCT decision
   * rather than a wiring one: a feed is a PUSH surface, where search and
   * notifications — which do honour the opt-in — are pull surfaces the reader
   * asked. Honouring it here means making `safetyFilter` viewer-aware, and that
   * starts putting NSFW into For You for opted-in readers. Until someone decides
   * that, this field is carried and read, and the filter above it decides.
   */
  showSensitiveContent?: boolean;
  /**
   * The viewer's Oxy account locales as canonical BCP-47 (`es-ES`, `en-US`),
   * primary first, resolved by `loadViewerFeedContext`. REGION-SIGNIFICANT: this
   * is what hydration resolves a post's VARIANT against, and `selectVariantForTag`
   * prefers the exact locale over the base subtag, so `pt-BR` and `pt-PT` are
   * different answers. `[]` for an anonymous viewer.
   *
   * NOT the readability set — see {@link viewerBaseLanguages}, which answers a
   * different question in a different unit.
   */
  viewerLanguages?: string[];
  /** Request preferences for variant selection, including for guests. */
  requestLanguages?: RequestLanguages;
  /**
   * The reader's READABILITY set: which languages they can read at all, as ISO
   * 639-1 BASE subtags, primary first, capped at 3. Resolved from the Oxy account,
   * else the request (`?lang=`, then `Accept-Language`) — so unlike
   * {@link viewerLanguages} it is populated for an ANONYMOUS reader, which is the
   * reader whose For You had no language signal at all. Never derived from
   * behavior: the learned array that used to drive this was appended to on any
   * interaction including a SKIP, so it drifted toward whatever the feed had
   * already shown.
   *
   * Base form, so it is already in the same unit as
   * `posts.classification_languages` and no consumer re-derives it. Region is
   * deliberately discarded — a Mexican Spanish reader reads Spain's Spanish.
   *
   * Three consumers, in descending strength: `viewerLanguageSql` (a HARD SQL
   * predicate on the discovery lanes and the popular fallback),
   * `languageMismatchPenalty` (the soft downrank covering what reaches ranking
   * without passing one of those queries), and the Discover relevance BOOST
   * (which orders and never excludes).
   *
   * EMPTY / absent ⇒ all three go neutral. An unknown reader is never filtered,
   * only an unmatched one.
   */
  viewerBaseLanguages?: string[];
  /**
   * The viewer's Mention-local per-user FEED TUNING (Phase 4B), loaded from
   * `UserSettings.feedTuning` by `loadViewerFeedContext`. The For You
   * discovery-gate filter modules read `feedTuning.forYou` as EFFECTIVE overrides
   * layered over the `MtnConfig.feed.discoveryGate` config defaults (toggle a gate
   * module off / re-tune its threshold for THIS viewer only), while
   * `forYouDefinition` stays static. Absent for anonymous viewers, viewers with no
   * tuning, or on any load failure ⇒ the config-default gate applies unchanged.
   */
  feedTuning?: FeedTuning;
  /**
   * Lane ids THIS reader has silenced (`LaneMute`), resolved once per request by
   * `loadViewerFeedContext`. Applied by `FeedEngine` as an in-memory predicate
   * over the merged pool — see there for why it is not a `FilterModule` and not a
   * query clause. Empty / absent for anonymous readers and for the overwhelming
   * majority of authenticated ones, in which case the predicate is never built.
   */
  mutedLaneIds?: string[];
}

export interface FeedAPI {
  readonly descriptor: FeedDescriptor;

  /**
   * Fetch a page of feed items.
   */
  fetch(options: FeedFetchOptions, context: FeedContext): Promise<FeedAPIResponse>;
}
