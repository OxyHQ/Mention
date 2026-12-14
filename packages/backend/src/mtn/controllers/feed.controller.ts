import { EXPLORE_RANKING_VERSION } from '../feed/CursorBuilder';
import {
  previousRecommendationCacheNamespace,
  recommendationCacheNamespace,
} from '../feed/recommendation/policy';
import { eligibleActivitySubscriptionAuthors } from '../../services/notifications/activitySubscriptionInterest';
import { ApiError, respondWithApiError } from '../../utils/error';
import { canSeeUnratedMaterial } from '../../services/moderation/contentAccessBatcher';
import { revalidateAnonymousFeed } from '../../services/feed/revalidateAnonymousFeed';
/**
 * MTN Feed Controller
 *
 * Clean orchestrator replacing the 2186-line monolith.
 * Flow: parse descriptor → resolve FeedAPI → fetch → apply tuner → respond.
 */

import type { Response } from 'express';
import {
  BOOST_AMOUNT_PARAM,
  isAuthorVideoSort,
  isValidFeedDescriptor,
  parseFeedDescriptor,
} from '@mention/shared-types';
import { MtnConfig } from '../../config';
import { allowsPaidPromotion } from '../../services/monetization/promotion/eligibility';
import { attachPromotionBalances } from '../../services/monetization/promotion/boostPot';
import {
  recordPromotionImpressions,
  sealPromotionDelivery,
} from '../../services/monetization/promotion/impressions';
import type {
  AuthorVideoSort,
  FeedDescriptor,
  FeedPostViewCounts,
  HydratedPost,
  SlicedFeedResponse,
} from '@mention/shared-types';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import {
  isWithheldFromProtectedProfile,
  resolveDefinition,
} from '../feed/definitions/resolveDefinition';
import { protectionsFor } from '@oxy.so/contracts';
import { ageBandOf } from '../../utils/ageBand';
import { socialInputs } from '../feed/definitions/socialInputs';
import { feedEngine } from '../feed/engine/FeedEngine';
import type { FeedEngineContext } from '../feed/engine/types';
import { loadViewerFeedContext } from '../feed/feedContext';
import {
  languageLadder,
  requestLanguageCandidates,
  type RequestLanguages,
} from '../../utils/viewerLanguage';
import { resolveDiscoveryGateBucket } from '../feed/discoveryGateExperiment';
import { FeedGeneratorFeed } from '../feed/feeds/FeedGeneratorFeed';
import type { FeedAPI } from '../feed/FeedAPI';
import { FeedTuner } from '../feed/FeedTuner';
import { planInterstitials } from '../feed/interstitials/planInterstitials';
import {
  parseInterstitialEvent,
  recordInterstitialEvent,
} from '../feed/interstitials/interstitialTelemetry';
import { FeedResponseBuilder } from '../../utils/FeedResponseBuilder';
import { queryString } from '../../utils/queryParams';
import { VIDEO_FEED_ORIENTATIONS } from '../../utils/feedQueryBuilder';
import { type PrivacyState, UserPrivacyManager } from '../UserPrivacyManager';
import { trackFeedInteractions } from '../feed/FeedInteractionTracker';
import { parseFeedInteractionBatch } from '../feed/interactionTelemetry';
import { federatedProfileSync } from '../../connectors/federatedProfileSync';
import { type ProfileViewer, profileViewerOf } from '../../connectors/profileViewAdmission';
import { ownerHasProfileAffectingLane } from '../../services/feed/laneVisibility';
import { logger } from '../../utils/logger';
import { recordFeedFailure } from '../feed/feedMetrics';
import { getRuntimeOxyClient } from '../../runtime/oxyClient';
import type { OxyClient } from '../../utils/privacyHelpers';
import { createScopedOxyClient } from '../../utils/oxyHelpers';
import { safetyRequesterFor } from '../../utils/safetyRequester';
import { catalogReader } from '../../services/watch/filmCatalog';
import { findActorsByUris } from '../../db/federation/actorRepository';
import { distinctRemoteActorUris } from '../../db/federation/followRepository';
import { feedSeenPostsService } from '../../services/feed/FeedSeenPostsService';
import { publicPageIds, rememberPublicPage } from '../feed/recommendation/pageOverlap';
import { anonFeedCache, type AnonFeedEntry } from '../../services/feed/anonFeedCache';
import {
  anonFreshMsFor,
  anonKeepSecondsFor,
  isCatalogueTopicHead,
} from '../../services/feed/anonFeedFreshness';
import { hasUnresolvedAuthor } from '../../services/feed/revalidateAnonymousFeed';
import {
  captureHydrationRevisions,
  type HydrationRevisions,
} from '../../services/posts/hydrationRevisions';
import { loadMuteWords } from '../../services/moderation/safety/viewerSafety';
import { canRequestReadPost } from '../../services/posts/access/postReadAccess';
import { dropSliceItems } from '../feed/sliceItems';
import { showsSensitivePost } from '../feed/feedSafety';

/**
 * Re-derive the flat `items` mirror from `slices`.
 *
 * ONLY call this when `slices` is the authoritative representation — i.e. the
 * response actually came back sliced. A FLAT feed (`slices: []`, posts in
 * `items`) is the sole representation for `saved`, the profile likes tab,
 * `feedgen|<uri>` and the popular fallback, and re-flattening one of those wipes
 * its entire page to `items: []`.
 */
function syncFlattenedItemsWithSlices(
  response: Pick<SlicedFeedResponse, 'slices' | 'items' | 'totalCount'>,
): void {
  response.items = FeedResponseBuilder.flattenSlicesToItems(response.slices);
  response.totalCount = response.items.length;
}

/**
 * Drop every post by an author the viewer blocked or muted, from BOTH
 * representations of the response.
 *
 * The two representations are mutually exclusive (`buildSlicedResponse` derives
 * `items` from `slices`; the flat paths emit `slices: []`), so the branch is on
 * which one the feed produced — NOT on doing both and then re-flattening, which
 * emptied every flat feed and simultaneously undid the item-level pass.
 *
 * Within a slice the judgement differs by role ({@link dropSliceItems}):
 * - the SUBJECT post is excluded → the whole slice goes.
 * - a CONTEXT post is excluded (a `replyContext` parent by a muted author, the
 *   only mixed-author shape we build) → drop just that item and keep the reply.
 *   Blocking or muting someone means "hide their posts", not "hide everyone who
 *   answers them"; dropping the slice would censor an allowed author's post
 *   because of who they replied to. The degraded slice is a shape the feed
 *   already produces on its own (`ThreadSlicingService` emits a bare `[reply]`
 *   whenever the parent is unavailable), and `PostHydrationService.hydrateSlices`
 *   trims ACL-denied items from a slice exactly this way — thread flags and
 *   `_sliceKey` recomputed, `reason` retained so `hideReplies` still sees it.
 */
function excludeAuthorsFromResponse(
  response: Pick<SlicedFeedResponse, 'slices' | 'items' | 'totalCount'>,
  excludedUserIds: ReadonlySet<string>,
): void {
  const isExcluded = (post: HydratedPost | undefined): boolean =>
    UserPrivacyManager.excludesPost(post, excludedUserIds);

  if (response.slices.length === 0) {
    response.items = response.items.filter((post) => !isExcluded(post));
    response.totalCount = response.items.length;
    return;
  }

  response.slices = dropSliceItems(response.slices, isExcluded);
  syncFlattenedItemsWithSlices(response);
}

/**
 * A profile's own tabs (`author|<id>|<filter>`, and a lane's tab `lane|<id>`): a list the viewer opened on purpose.
 *
 * X's rule: the viewer's mutes and muted words thin what is pushed at them (timelines, search, notifications), never a profile they open,
 * so an account they muted, or whose posts carry a muted word, shows its posts on its own profile. A block still removes the blocked
 * account's posts (its profile answers the block itself), and a sensitive post is sent with its flag for the app to draw behind its cover
 * (signed out and for a protected minor it stays withheld).
 */
export function isProfileTabFeed(descriptor: FeedDescriptor): boolean {
  const { source } = parseFeedDescriptor(descriptor);
  return source === 'author' || source === 'lane';
}

/** The authors whose posts a page leaves out for this viewer: on a profile's tab the ones they blocked, elsewhere those and the ones they muted. */
export function excludedAuthorsFor(
  descriptor: FeedDescriptor,
  privacyState: Pick<PrivacyState, 'blockedUserIds' | 'excludedUserIds'>,
): ReadonlySet<string> {
  return isProfileTabFeed(descriptor) ? privacyState.blockedUserIds : privacyState.excludedUserIds;
}

/** Hard cap on the mutual-id set threaded into the Mutuals feed context. */
const MAX_MUTUAL_IDS = 5000;

/**
 * Federated mutuals: remote actors the viewer both follows (accepted outbound)
 * AND is followed by (accepted inbound), mapped to their linked Oxy user ids.
 */
async function getFederatedMutualIds(
  localUserId: string,
  acceptedOutboundUris?: Promise<string[]>,
): Promise<string[]> {
  const [outbound, inbound] = await Promise.all([
    // Shared with the feed context's follow-graph merge when the caller has that
    // read in flight already — the outbound half of this pair was byte-identical
    // to it on every authenticated request.
    acceptedOutboundUris ??
      distinctRemoteActorUris({ localUserId, direction: 'outbound', statuses: ['accepted'] }),
    distinctRemoteActorUris({ localUserId, direction: 'inbound', statuses: ['accepted'] }),
  ]);
  const outboundSet = new Set(outbound);
  const mutualUris = inbound.filter((uri) => outboundSet.has(uri));
  if (mutualUris.length === 0) return [];

  // `{ oxyUserId: { $ne: null } }` is dropped rather than translated — the
  // filter below already discards an unlinked actor, and `<> null` in SQL is
  // NULL, which `WHERE` treats as no match, so the literal translation would
  // have made every viewer's Mutuals feed empty.
  const actors = await findActorsByUris(mutualUris);
  return actors
    .map((actor) => actor.oxyUserId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * The viewer's mutual-follow author ids: Oxy graph mutuals ∪ federated mutuals,
 * deduped and capped. A failure in EITHER source rejects: half a mutual set is
 * not the viewer's mutuals, and the Mutuals feed built from it would show a
 * subset as if it were everything.
 *
 * `oxyClient` must be the REQUEST's viewer-scoped client: Oxy derives the
 * viewer from the credential, and the process-wide service client has none, so
 * it is always answered `[]`.
 *
 * `acceptedOutboundFollowUris` is the caller's already-in-flight read of the
 * viewer's accepted outbound federated follows, forwarded to
 * {@link getFederatedMutualIds} so the intersection reuses it instead of
 * re-issuing it.
 */
async function computeMutualIds(
  currentUserId: string,
  oxyClient: OxyClient | undefined,
  acceptedOutboundFollowUris?: Promise<string[]>,
): Promise<string[]> {
  // The two sources are independent, so neither waits for the other.
  const [oxyMutualIds, federatedMutualIds] = await Promise.all([
    oxyClient
      ? oxyClient.follows.mutualIds({ limit: MAX_MUTUAL_IDS }).then((ids) => ids.filter(Boolean))
      : Promise.reject(new Error('No viewer-scoped Oxy client for the mutual-follow read')),
    getFederatedMutualIds(currentUserId, acceptedOutboundFollowUris),
  ]);

  return Array.from(new Set([...oxyMutualIds, ...federatedMutualIds])).slice(0, MAX_MUTUAL_IDS);
}

/** Hard cap on the friends-of-friends id set threaded into the feed context. */
const MAX_FOF_IDS = 5000;

/**
 * The viewer's friends-of-friends author ids for the Friends-of-Friends feed,
 * from Oxy's follows-of-follows read on the REQUEST's viewer-scoped client (see
 * {@link computeMutualIds} for why it must be that one). Bounded and deduped by
 * the endpoint contract (excludes the viewer's own follows and self). A failure
 * rejects: the feed is nothing but this set.
 */
async function computeFriendsOfFriendsIds(oxyClient: OxyClient | undefined): Promise<string[]> {
  if (!oxyClient) throw new Error('No viewer-scoped Oxy client for the friends-of-friends read');
  const ids = await oxyClient.follows.followsOfFollowsIds({ limit: MAX_FOF_IDS });
  return ids.filter((id) => typeof id === 'string' && id.length > 0).slice(0, MAX_FOF_IDS);
}

/** Retrying a delegated request cannot supply a graph outside its connection. */
function graphUnavailable(cause: unknown): ApiError {
  if (
    cause &&
    typeof cause === 'object' &&
    'code' in cause &&
    cause.code === 'SERVICE_DELEGATION_NOT_AUTHORIZED'
  ) {
    return new ApiError(
      403,
      'This connection cannot read the relationships required by this feed. Open it in Mention.',
      cause.code,
    );
  }
  logger.warn('[MtnFeedController] Viewer graph unavailable for a graph feed', cause);
  return new ApiError(
    503,
    "The viewer's follow graph is temporarily unavailable",
    'SOCIAL_GRAPH_UNAVAILABLE',
  );
}

/**
 * Resolve the one descriptor still served by a legacy FeedAPI: `feedgen|uri`
 * (external generator stub). Custom feeds are engine-owned (via
 * `resolveDefinition`); everything else returns `null`.
 */
function resolveLegacyFeed(descriptor: FeedDescriptor): FeedAPI | null {
  const { source, params } = parseFeedDescriptor(descriptor);
  if (source === 'feedgen') return new FeedGeneratorFeed(params[0]);
  return null;
}

/**
 * Keyspace isolator for {@link anonFeedCache}. The MTN controller emits a
 * `SlicedFeedResponse`, whereas the legacy feed controller caches a flat
 * `FeedResponse` under the same key helper — namespacing guarantees the two
 * never read each other's entries for an overlapping descriptor name.
 */
// Hydrated anonymous DTOs must not reuse pre-fix entries that omitted quote subjects.
const ANON_FEED_CACHE_NAMESPACE = 'mtn:quote-v2:locale-v1';

/**
 * A first page kept under the previous recommendation rules, without its
 * continuation: that cursor's session is bound to those rules and would answer
 * 410. Fail-soft, since a live build is the ordinary answer.
 */
async function readPreviousRulesPage(
  key: string,
  requestLanguages: RequestLanguages,
  country: string | null,
) {
  try {
    return await anonFeedCache.readStale(key, requestLanguages, {
      withoutContinuation: true,
      country,
    });
  } catch (error) {
    logger.warn('[MtnFeedController] Previous anonymous page unreadable', error);
    return null;
  }
}

/**
 * The part of the anonymous keyspace a descriptor's pages are kept in: the part that predates the recommendation rules' own suffix, which
 * keeps cached pages from bypassing the Explore score-version cutover or the primary-ranked Media and Videos first pages.
 */
function anonNamespaceFor(descriptor: FeedDescriptor): string {
  if (descriptor === 'videos') return `${ANON_FEED_CACHE_NAMESPACE}:videos-v2`;
  return descriptor === 'explore'
    ? `${ANON_FEED_CACHE_NAMESPACE}:explore-v${EXPLORE_RANKING_VERSION}`
    : descriptor === 'media'
      ? `${ANON_FEED_CACHE_NAMESPACE}:media-v2`
      : ANON_FEED_CACHE_NAMESPACE;
}

/** The author whose profile's FIRST page this request is, or undefined for any other page. */
function firstAuthorPageOf(
  descriptor: FeedDescriptor,
  cursor: string | undefined,
): string | undefined {
  if (cursor) return undefined;
  const { source, params } = parseFeedDescriptor(descriptor);
  return source === 'author' ? params[0] || undefined : undefined;
}

/**
 * An author feed served EMPTY on its FIRST page is how a federated profile gets
 * discovered: nobody has imported that actor's posts yet. Hand the author to the
 * federation layer, which syncs their outbox in the background and tells us
 * whether to report the page as `pending` (client shows a loading state and
 * refetches shortly, instead of rendering a permanently empty profile).
 *
 * Nothing here blocks on remote I/O — `syncOnProfileView` awaits one indexed
 * lookup and detaches the network work. A later page (`cursor` present) is a
 * genuine end-of-feed. A first page WITH items is never pending, but it still
 * refreshes a federated author in the background (`refreshOnProfileView`).
 *
 * LANES change what an empty first page MEANS. An author who curated every one of
 * their lanes off the profile has an empty tab and a full archive — that page is
 * CURATION, not federated data we failed to import. `syncOnProfileView` would
 * still answer `false` for a local author (no `FederatedActor` row), so nothing
 * would be marked pending and no polling loop would start; but it calls
 * `runInBackground` UNCONDITIONALLY, which costs an Oxy `getUserById` per profile
 * view. Lanes turn that from a rare path into a routine one, so the probe below
 * short-circuits it: one indexed `exists`, only on the already-rare empty first
 * page.
 */
async function resolveAuthorFeedPending(
  descriptor: FeedDescriptor,
  cursor: string | undefined,
  foundPosts: number,
  viewer: ProfileViewer,
): Promise<boolean> {
  const authorId = firstAuthorPageOf(descriptor, cursor);
  if (!authorId) return false;
  if (foundPosts > 0) {
    // A profile that already has posts is refreshed in the background, so an
    // account nobody follows does not stay frozen at its first import.
    federatedProfileSync.refreshOnProfileView(authorId, viewer);
    return false;
  }
  if (await ownerHasProfileAffectingLane(authorId)) return false;
  return federatedProfileSync.syncOnProfileView(authorId, viewer);
}

/**
 * `&sort=` on a channel's videos tab (`author|<id>|videos`): `undefined` for no sort or `recent`
 * (the default order), `null` for a value that is not one of `AUTHOR_VIDEO_SORTS`. Ignored
 * on every other descriptor.
 */
function parseAuthorVideoSort(
  descriptor: FeedDescriptor,
  query: AuthRequest['query'],
): Exclude<AuthorVideoSort, 'recent'> | undefined | null {
  const { source, params } = parseFeedDescriptor(descriptor);
  if (source !== 'author' || params[1] !== 'videos') return undefined;
  const sort = queryString(query.sort);
  if (!isAuthorVideoSort(sort)) return sort === undefined ? undefined : null;
  return sort === 'recent' ? undefined : sort;
}

/**
 * The videos feed's `orientation` and `minDuration`. `orientation` is one of the
 * lanes a surface reads (`portrait`: Clips, `landscape`: Watch); any other value
 * is `null`, a 400, never a silent fall back to the default lane.
 */
function parseVideoFeedFilters(
  descriptor: FeedDescriptor,
  query: AuthRequest['query'],
): FeedEngineContext['videoFilters'] | undefined | null {
  if (parseFeedDescriptor(descriptor).source !== 'videos') return undefined;

  const orientationParam = queryString(query.orientation);
  const orientationRaw = orientationParam?.trim().toLowerCase() ?? '';
  const orientation = VIDEO_FEED_ORIENTATIONS.find((lane) => lane === orientationRaw);
  if (query.orientation !== undefined && !orientation) return null;

  const minDurationRaw =
    typeof query.minDuration === 'string' ? parseInt(query.minDuration, 10) : NaN;
  const minDurationSec =
    Number.isFinite(minDurationRaw) && minDurationRaw > 0 ? minDurationRaw : undefined;

  if (!orientation && minDurationSec === undefined) return undefined;
  return { orientation, minDurationSec };
}

class MtnFeedController {
  /**
   * GET /api/feed?descriptor=for_you&cursor=...&limit=30
   *
   * Unified feed endpoint. Resolves any feed descriptor.
   */
  async getFeed(req: AuthRequest, res: Response): Promise<void> {
    // Set when this request leads the rebuild of an expired anonymous page; see
    // `anonFeedCache.claimBuild`. Settled with the page once built, and with
    // `null` in the `finally` on every other way out.
    let settleAnonBuild: ((entry: AnonFeedEntry | null) => void) | undefined;
    // True once a stale anonymous page has been sent: the rest of the handler is
    // then a background refresh of the cache and must not answer a second time.
    let servedStale = false;
    let servedTopicPosts = false;
    const reply = (status: number, body: Record<string, unknown>) => {
      if (!res.headersSent) res.status(status).json(body);
    };
    try {
      // Read query params through `queryString`, never through a cast: a tampered
      // `?cursor[]=a&cursor[]=b` arrives as an ARRAY, and the interstitial planner
      // hashes the cursor character by character — an array there is an unhandled
      // TypeError, i.e. a 500 from a crafted URL.
      const descriptorParam = queryString(req.query.descriptor);
      if (!descriptorParam || !isValidFeedDescriptor(descriptorParam)) {
        reply(400, { success: false, error: 'Invalid or missing feed descriptor' });
        return;
      }

      // `isValidFeedDescriptor` is a type guard, so this is already a FeedDescriptor.
      const descriptor: FeedDescriptor = descriptorParam;
      const cursor = queryString(req.query.cursor);
      const limit = Math.min(
        Math.max(
          parseInt(queryString(req.query.limit) ?? '', 10) || MtnConfig.feed.defaultLimit,
          1,
        ),
        MtnConfig.feed.maxLimit,
      );
      const requestedVideoFilters = parseVideoFeedFilters(descriptor, req.query);
      if (requestedVideoFilters === null) {
        reply(400, { success: false, error: 'Invalid orientation: portrait or landscape' });
        return;
      }
      const relatedTo = queryString(req.query.relatedTo)?.trim();
      if (
        req.query.relatedTo !== undefined &&
        (!relatedTo ||
          relatedTo.length > 128 ||
          descriptor !== 'videos' ||
          req.query.cursor !== undefined ||
          (requestedVideoFilters?.orientation && requestedVideoFilters.orientation !== 'landscape'))
      ) {
        reply(400, { success: false, error: 'Invalid related video request' });
        return;
      }
      const videoFilters: FeedEngineContext['videoFilters'] = relatedTo
        ? { ...requestedVideoFilters, orientation: 'landscape', relatedTo }
        : requestedVideoFilters;
      // A channel's videos tab takes `&sort=recent|popular|oldest`; another value there is a 400.
      // Every other descriptor leaves `sort` to its own reading below (Following's).
      const authorVideoSort = parseAuthorVideoSort(descriptor, req.query);
      if (authorVideoSort === null) {
        reply(400, { success: false, error: 'Invalid videos sort' });
        return;
      }

      const currentUserId = req.user?.id;

      // The reader's REQUEST languages (`?lang=`, then `Accept-Language`). For a
      // signed-in reader these are only the fallback rung behind their Oxy account
      // locales, resolved inside `loadViewerFeedContext`; for a signed-out reader
      // they are the whole declaration, which is why they are also resolved HERE,
      // synchronously — the anon cache key is built before the context load and
      // has to name the languages the page was actually built for.
      const requestLanguages = requestLanguageCandidates(req);
      const requestLanguageTags = languageLadder(requestLanguages);
      // The reader's proven country: a shared anonymous page is re-checked against it on every read.
      const readerCountryCode = catalogReader(req).country;

      // Anonymous feeds are shared across logged-out viewers (no per-user
      // following/blocked/muted/seen state — see loadViewerFeedContext), so the
      // fully built page is cached in Redis for a short window. Reading here
      // short-circuits the entire context load + engine run + hydration. The key
      // captures everything that varies an anon result (descriptor, limit, cursor,
      // AND the reader's languages, which now steer the discovery predicate); it is
      // namespaced so it never collides with the legacy controller's
      // differently-shaped cache. Fail-soft: a miss/error falls straight through to
      // a live build. Authenticated feeds are personalized and must never be cached.
      // The part of the keyspace that predates the recommendation rules' own
      // suffix: keep cached pages from bypassing the Explore score-version cutover
      // or the primary-ranked Media and Videos first pages.
      const anonNamespace = anonNamespaceFor(descriptor);
      const anonKeyIn = (namespace: string): string =>
        anonFeedCache.buildKey({
          namespace,
          type: descriptor,
          limit,
          cursor,
          languages: requestLanguageTags,
          ...(videoFilters || authorVideoSort
            ? {
                filters: {
                  ...(videoFilters as Record<string, unknown> | undefined),
                  ...(authorVideoSort ? { sort: authorVideoSort } : {}),
                },
              }
            : {}),
        });
      // Contextual pages depend on the anchor's current read permissions and
      // classification. Leave anonymous shared caching to the catalog pages.
      const anonCacheKey =
        !currentUserId && !relatedTo
          ? anonKeyIn(recommendationCacheNamespace(descriptor, anonNamespace))
          : undefined;
      if (anonCacheKey) {
        const cached = await anonFeedCache.read(
          anonCacheKey,
          requestLanguages,
          anonFreshMsFor(descriptor),
          readerCountryCode,
        );
        if (cached?.freshness === 'fresh') {
          res.json({ success: true, data: cached.page });
          return;
        }
        // Past freshness but still kept: answer with it NOW and let one request
        // rebuild it. Nobody waits for a build, and nobody builds a second copy.
        let stale = cached?.page ?? null;
        // Just after a rule change nothing is kept under the current rules yet:
        // the previous first page stands in while this request builds one.
        const previousNamespace = cursor
          ? undefined
          : previousRecommendationCacheNamespace(descriptor, anonNamespace);
        if (!stale && previousNamespace) {
          stale = await readPreviousRulesPage(
            anonKeyIn(previousNamespace),
            requestLanguages,
            readerCountryCode,
          );
        }
        if (stale) {
          res.json({ success: true, data: stale });
          servedStale = true;
          servedTopicPosts = isCatalogueTopicHead(descriptor, cursor) && stale.items.length > 0;
        }
        const build = anonFeedCache.claimBuild(anonCacheKey);
        if (build.role === 'join' && servedStale) {
          return;
        }
        if (build.role === 'join') {
          const shared = await build.result;
          if (shared) {
            res.json({
              success: true,
              data: await revalidateAnonymousFeed(shared, requestLanguages, readerCountryCode),
            });
            return;
          }
        } else {
          settleAnonBuild = build.settle;
        }
      }

      // Everything the feed needs before the engine runs is INDEPENDENT, so it
      // loads CONCURRENTLY instead of in a serial waterfall (this was ~4 sequential
      // round trips of pure latency on the hottest path):
      //   - privacy state (blocked/muted authors) — applied to the response below;
      //   - the viewer feed context (following/followers/subscribed lists/learned
      //     behavior/region/sensitive opt-in), assembled by the shared loader;
      //   - the descriptor-scoped mutual / friends-of-friends id sets (below);
      //   - the viewer's muted words (prefetched; only awaited if the page has
      //     slices — see the tuner block).
      // Every branch but the privacy state soft-fails to a safe default. The
      // privacy state fails CLOSED: with no fresh or stale copy of the viewer's
      // blocks it throws, because a feed served without them could show a
      // blocked author.
      const feedSource = parseFeedDescriptor(descriptor).source;
      const profileTab = isProfileTabFeed(descriptor);
      const requestedSort = queryString(req.query.sort);
      if (
        feedSource === 'following' &&
        requestedSort !== undefined &&
        requestedSort !== 'chronological' &&
        requestedSort !== 'relevance'
      ) {
        reply(400, { success: false, error: 'Invalid Following sort' });
        return;
      }
      // Protected accounts land on chronological Following instead of ranked Home.
      const { feedProfile } = protectionsFor(ageBandOf(req.user));
      const requestOxyClient = createScopedOxyClient(req);
      // Viewer-private endpoints (blocks/restrictions) must use ONLY the
      // authenticated request client. Graph reads retain the existing singleton
      // fallback so feeds still degrade as they did when no bearer is available.
      const feedOxyClient = requestOxyClient ?? (getRuntimeOxyClient() as unknown as OxyClient);

      // Prefetched here so it runs in parallel with the context load; only consumed
      // (awaited) below if the built page actually has slices. `loadMuteWords`
      // never rejects (soft-fails to `[]`), so leaving it un-awaited on a blank page
      // cannot surface an unhandled rejection.
      // A profile's tab never applies them (`isProfileTabFeed`), so it reads none.
      const muteWordsPromise = profileTab ? Promise.resolve([]) : loadMuteWords(currentUserId);

      // The viewer's accepted OUTBOUND federated follows, read ONCE and handed to
      // both consumers as the same pending read: the feed context merges it into
      // `followingIds`, and the mutual-id intersection needs the identical set.
      // Measured, this statement ran three times per authenticated For You request
      // and two of the three were byte-identical.
      //
      // Started here (not awaited) so both consumers still run in parallel — an
      // await at this point would trade a statement for a serial round trip. It
      // soft-fails to `[]` HERE rather than in each consumer, which is what makes
      // sharing safe: a shared promise must never reject, or whichever consumer
      // has not reached its `await` yet has no handler attached. Both consumers
      // already treat an empty set as "no federated follows".
      const acceptedOutboundFollowUris = currentUserId
        ? distinctRemoteActorUris({
            localUserId: currentUserId,
            direction: 'outbound',
            statuses: ['accepted'],
          }).catch((error): string[] => {
            logger.warn('[MtnFeedController] Failed to load federated following', error);
            return [];
          })
        : undefined;

      const contextRead = loadViewerFeedContext(
        currentUserId,
        feedOxyClient,
        acceptedOutboundFollowUris,
        requestLanguages,
        {
          activitySubscriptions: feedSource === 'for_you',
          // Profile tabs use chronological or stored relationship order and
          // never source posts from subscribed lists or learned behavior.
          personalization: !profileTab,
        },
      );
      const definitionRead = (async () => {
        const storedSort =
          feedSource === 'following' && requestedSort === undefined
            ? (await contextRead).feedSettings?.following?.sort
            : undefined;
        const followingSort: 'relevance' | 'chronological' =
          (requestedSort ?? storedSort) === 'relevance' ? 'relevance' : 'chronological';
        const resolveContext = { currentUserId, followingSort, feedProfile, authorVideoSort };
        const definition = await resolveDefinition(descriptor, resolveContext);
        // Only definitions that consume the seen set prefetch it. The hot ranked
        // presets resolve without waiting for the viewer context.
        const secondaryPage =
          !cursor &&
          !relatedTo &&
          feedProfile !== 'protected' &&
          (descriptor === 'trending' || descriptor === 'explore');
        const seenPostIdsPrefetch =
          currentUserId && !relatedTo && (definition?.execution?.seenPosts || secondaryPage)
            ? feedSeenPostsService.getSeenPostIds(currentUserId)
            : secondaryPage && anonCacheKey
              ? publicPageIds(descriptor, requestLanguageTags)
              : undefined;
        return {
          definition,
          resolveContext,
          seenPostIdsPrefetch,
          social: socialInputs(definition),
        };
      })();

      const [privacyState, context, mutualIds, fofIds, resolved] = await Promise.all([
        currentUserId
          ? UserPrivacyManager.loadPrivacyState(currentUserId, {
              oxyClient: requestOxyClient,
            })
          : Promise.resolve(null),
        contextRead,
        // Wait only for the definition. Both reads can still overlap the context
        // and share the accepted outbound follows already in flight.
        definitionRead.then(async ({ social }) => {
          if (!currentUserId || !social.readMutuals) return null;
          try {
            return await computeMutualIds(
              currentUserId,
              requestOxyClient,
              acceptedOutboundFollowUris,
            );
          } catch (error) {
            if (social.mutualsRequired) throw graphUnavailable(error);
            logger.warn('[MtnFeedController] Failed to load mutual ids', error);
            return null;
          }
        }),
        definitionRead.then(async ({ social }) => {
          if (!currentUserId || !social.readFriendsOfFriends) return null;
          try {
            return await computeFriendsOfFriendsIds(requestOxyClient);
          } catch (error) {
            throw graphUnavailable(error);
          }
        }),
        definitionRead,
      ]);
      const { definition: resolvedDefinition, resolveContext, seenPostIdsPrefetch } = resolved;

      // A lane the viewer muted is a mute too: it thins their timelines, never the publisher's profile (`isProfileTabFeed`).
      if (profileTab) context.mutedLaneIds = [];
      context.allowsPaidPromotion = allowsPaidPromotion(ageBandOf(req.user));
      context.rendersBoostAmount = queryString(req.query[BOOST_AMOUNT_PARAM]) === '1';
      context.privacyOxyClient = requestOxyClient;
      context.safetyRequester = safetyRequesterFor(req);
      context.catalogReader = catalogReader(req);
      context.seenPostIdsPrefetch = seenPostIdsPrefetch;
      // Thread the privacy lists this request already paid for into hydration,
      // which otherwise re-asks Oxy for both on every hydration call the page
      // makes — and a For You page hydrates more than once. Same arrangement as
      // the follow graph `loadViewerFeedContext` threads; see `viewerPrivacy` on
      // `HydrationOptions` for why this keeps the fail-closed contract.
      if (privacyState) {
        context.excludedAuthorIds = [...excludedAuthorsFor(descriptor, privacyState)];
        context.activitySubscribedAuthorIds = eligibleActivitySubscriptionAuthors(
          context.activitySubscribedAuthorIds,
          context.userBehavior,
          [...privacyState.excludedUserIds],
        );
        context.viewerPrivacy = {
          blockedIds: [...privacyState.blockedUserIds],
          restrictedIds: [...privacyState.restrictedUserIds],
        };
      }
      if (videoFilters) {
        context.videoFilters = videoFilters;
      }
      if (mutualIds) {
        context.mutualIds = mutualIds;
      }
      if (fofIds) {
        context.fofIds = fofIds;
      }

      // Phase 7 discovery-gate A/B: assign this For You viewer a stable cohort so
      // the gate is enforced (`gate-on`) or measure-only (`gate-off`) for them,
      // letting the two be compared before full enforcement. `undefined` (the
      // default — experiment off, or non-For-You) leaves gate behavior on the
      // global shadow config.
      if (currentUserId && (feedSource === 'for_you' || feedSource === 'explore')) {
        const bucket = resolveDiscoveryGateBucket(currentUserId);
        if (bucket) {
          context.discoveryGateBucket = bucket;
        }
      }

      if (
        resolvedDefinition === null &&
        feedProfile === 'protected' &&
        (await isWithheldFromProtectedProfile(descriptor, resolveContext))
      ) {
        reply(403, {
          success: false,
          error: 'This feed is not available for this account',
          code: 'FEED_WITHHELD_FOR_PROFILE',
        });
        return;
      }

      if (relatedTo && !(await canRequestReadPost(req, relatedTo))) {
        reply(404, { success: false, error: 'Post not found' });
        return;
      }
      const definition =
        relatedTo && resolvedDefinition
          ? {
              ...resolvedDefinition,
              execution: {
                ...resolvedDefinition.execution,
                anonymousRankedFirst: true,
                popularFallback: undefined,
                seenPosts: false,
                sessionPagination: false,
                threadGrouping: false,
              },
            }
          : resolvedDefinition;

      if (context.socialGraphUnavailable && resolved.social.graphRequired) {
        throw graphUnavailable('following list unreadable');
      }
      // The external generator stub is the only descriptor outside the engine.
      const feedApi = definition ? null : resolveLegacyFeed(descriptor);
      const runFeed = definition
        ? () => feedEngine.run(definition, context, { cursor, limit })
        : feedApi
          ? () => feedApi.fetch({ cursor, limit }, context)
          : null;
      if (!runFeed) {
        reply(400, { success: false, error: `Unsupported feed descriptor: ${descriptor}` });
        return;
      }
      // An anonymous page is cached with the record revisions its hydration
      // rendered from, so a cache hit can re-authorize it without hydrating it
      // again (see `revalidateAnonymousFeed`).
      let hydrationRevisions: HydrationRevisions | undefined;
      let response: SlicedFeedResponse;
      if (anonCacheKey) {
        const captured = await captureHydrationRevisions(runFeed);
        response = captured.result;
        hydrationRevisions = captured;
      } else {
        response = await runFeed();
      }
      if (relatedTo) {
        response.hasMore = false;
        delete response.nextCursor;
      }
      // What the sources found, before this viewer's own rules narrow the page:
      // a page those rules empty is not an author nobody has imported yet.
      const foundPosts = response.items.length;

      // Filter out posts from blocked/muted users (on a profile's tab, blocked only: `isProfileTabFeed`).
      const excludedAuthors = privacyState
        ? excludedAuthorsFor(descriptor, privacyState)
        : undefined;
      if (excludedAuthors && excludedAuthors.size > 0) {
        excludeAuthorsFromResponse(response, excludedAuthors);
      }

      // The viewer's own sensitive-content opt-in, already resolved this request
      // by `loadViewerFeedContext` (`context.showSensitiveContent`, read from
      // `userSettings.privacy.showSensitiveContent`). `undefined` for any
      // viewer/request path that never loaded it, and `!undefined` is `true`, so
      // a missing preference fails CLOSED (sensitive content hidden).
      // A profile's tab sends a signed-in adult its sensitive posts flagged, for the app's cover; signed out and for a protected minor they
      // stay withheld.
      const coversSensitive = profileTab && !!currentUserId && feedProfile !== 'protected';
      const hideSensitive = !context.showSensitiveContent && !coversSensitive;
      // A flat page (saved, likes, feedgen, the popular fallback) has no slices
      // for the tuners to see, so its gate is applied to the items themselves.
      if (hideSensitive && response.slices.length === 0) {
        response.items = response.items.filter(
          (post) => !showsSensitivePost(post, { viewerId: currentUserId }),
        );
        response.totalCount = response.items.length;
      }

      // Apply tuner pipeline
      if (response.slices.length > 0) {
        const muteWords = await muteWordsPromise;
        const tuner = FeedTuner.default();
        response.slices = tuner.apply(response.slices, {
          viewerId: currentUserId,
          // The graph the context already resolved — an `exclude-following` muted
          // word is evaluated against it without a second lookup.
          followedAuthorIds: context.followingIds,
          preferences: {
            muteWords,
            hideBoosts: false,
            hideReplies: false,
            hideSensitive,
          },
        });
        syncFlattenedItemsWithSlices(response);
      }

      if (MtnConfig.promotion.enabled && currentUserId && context.allowsPaidPromotion) {
        const posts = [
          ...new Set([
            ...response.items,
            ...response.slices.flatMap((slice) => slice.items.map(({ post }) => post)),
          ]),
        ];
        await Promise.all([
          attachPromotionBalances(posts, currentUserId),
          sealPromotionDelivery(posts, currentUserId),
        ]);
      }

      // A profile feed with nothing in it may be a federated author nobody has
      // imported yet — hand it to the federation layer (background sync) and
      // report `pending` so the client polls rather than showing an empty
      // profile. No-op for every other descriptor and for pages that have items.
      const viewer = profileViewerOf(req);
      const pending = await resolveAuthorFeedPending(descriptor, cursor, foundPosts, viewer);
      if (pending) {
        response.pending = true;
      }
      // A crawler's view of an empty profile imports nothing, so its page is not
      // kept for people: the next signed-out reader builds one and starts the import.
      const crawlerEmptyProfile =
        viewer.crawler && foundPosts === 0 && firstAuthorPageOf(descriptor, cursor) !== undefined;

      // Plan this page's recommendation-card placements. Pure, synchronous, and
      // I/O-free (it reads the already-truncated slices and the follow count the
      // context loaded anyway), so the feed never waits on recommendation data —
      // the client fetches each card's contents lazily. Planned LAST, after the
      // tuner has settled the final slice list, so a slot can only ever anchor to
      // a slice that actually shipped.
      //
      // Slots live at the TOP LEVEL of the response and NEVER inside
      // `slices[].items` — that array is flattened into `items[]`, which must stay
      // strictly posts for every existing client.
      //
      // Authenticated viewers only: slots are personalized (they key off the
      // viewer's graph), and an anonymous page is shared via `anonFeedCache`.
      //
      // The cards are unrated material, so they ride the decision this request's
      // hydration already received for exactly that question — no extra call.
      if (currentUserId && (await canSeeUnratedMaterial(safetyRequesterFor(req)))) {
        response.interstitials = planInterstitials({
          descriptor,
          slices: response.slices,
          // An unresolved follow list reads as an empty graph — the coldest
          // temperature, which is the right default: it bootstraps discovery.
          followingCount: context.followingIds?.length ?? 0,
          isFirstPage: !cursor,
          cursor,
          // The viewer, so the profile card is dropped on their own profile.
          currentUserId,
        });
      }

      // Persist the freshly built anonymous page (fail-soft; no-op for
      // authenticated requests). Written after the tuner pipeline so the cached
      // value is identical to what a live build returns, and not awaited: the
      // reader already has the page, and a slow cache must not delay it.
      //
      // A `pending` page is NEVER cached: it is a transient "posts are still
      // importing" answer, and serving it from cache for the TTL would pin the
      // client in a poll loop against a profile whose posts have already landed.
      // A page with an author Oxy could not resolve records an Oxy failure, not
      // the feed: it is not shared with joiners and never served as fresh (the
      // next reader gets a real build), but it IS kept as the stale page of last
      // resort, unless a clean one is already kept. While Oxy was unwell most
      // builds came out like this, nothing was ever kept, and every anonymous
      // reader waited for a build of their own.
      // A cold scan returning no hits must not erase a usable, reauthorized
      // topic page. Leave its original expiry alone. A later refresh may
      // recover and the next read will check edits and removals again.
      const emptyTopicRefresh = servedTopicPosts && response.items.length === 0;
      if (anonCacheKey && !response.pending && !crawlerEmptyProfile && !emptyTopicRefresh) {
        const entry: AnonFeedEntry = {
          page: response,
          revisions: hydrationRevisions?.revisions ?? {},
          unratedMaterialAllowed: hydrationRevisions?.unratedMaterialAllowed,
        };
        const degraded = hasUnresolvedAuthor(response);
        if (!degraded) {
          settleAnonBuild?.(entry);
          if (!cursor) void rememberPublicPage(descriptor, requestLanguageTags, response.items);
        }
        anonFeedCache
          .write(anonCacheKey, entry, {
            degraded,
            keepSeconds: anonKeepSecondsFor(descriptor, cursor, response.items.length),
          })
          .catch((error) => {
            logger.warn('[MtnFeedController] Anonymous feed cache write failed', error);
          });
      }

      if (!servedStale) {
        res.json({
          success: true,
          data: response,
        });
      }
    } catch (error) {
      // `baseDescriptor` folds anything that is not a valid descriptor into 'unknown'.
      const failedDescriptor = queryString(req.query.descriptor) ?? '';
      if (error instanceof ApiError) {
        recordFeedFailure(failedDescriptor, error.statusCode, error.code);
      } else {
        recordFeedFailure(failedDescriptor, 500, 'INTERNAL_ERROR');
      }
      if (servedStale) {
        // The reader already has the previous page; the next request retries.
        logger.warn('[MtnFeedController] Anonymous feed refresh failed; stale page kept', error);
        return;
      }
      if (respondWithApiError(res, error)) return;
      logger.error('[MtnFeedController] getFeed error', error);
      reply(500, { success: false, error: 'Failed to fetch feed' });
    } finally {
      // Releases any joiners on every path the page was not shared on; a no-op
      // once it was.
      settleAnonBuild?.(null);
    }
  }

  /**
   * POST /api/feed/mtn/interactions
   *
   * Record feed interaction data (impressions, clicks, engagement) for a BATCH
   * of posts. A feed reports many rows in one pass, so accepting one row per
   * request put a scrolling client over the per-IP feed rate limiter and dropped
   * the overflow. Validation lives in `parseFeedInteractionBatch`.
   *
   * Answers with the view totals the batch actually MOVED (`viewCounts`), so the
   * viewer's own screens can show the view they just caused instead of waiting
   * for the next feed fetch. Additive to the previous body — `success` is
   * unchanged, and a client that ignores the field behaves exactly as before.
   */
  async recordInteraction(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      // Optional auth: this route runs under `optionalAuth`, so anonymous public
      // browse reaches it too (the web feed reports impression telemetry for
      // everyone). There is no viewer to attribute an anonymous interaction to,
      // and ranking must never ingest anonymous signal — so silently no-op with a
      // 200 rather than 401. A 401 here spammed anonymous feeds with failed
      // requests and console errors.
      if (!userId) {
        res.json({ success: true });
        return;
      }

      const parsed = parseFeedInteractionBatch(req.body);
      if (!parsed.ok) {
        res.status(400).json({ success: false, error: parsed.error });
        return;
      }

      // One timestamp for the whole batch: the entries were observed together on
      // the client, and the queue's flush delay is not per-entry information.
      // One call for the batch, not one per entry: it writes the raw rows in one
      // insert and the viewer's preference signals in one locked write, and each
      // side effect fails soft on its own (`trackFeedInteractions`).
      const timestamp = new Date();
      const counts = await trackFeedInteractions(
        parsed.interactions.map((interaction) => ({ ...interaction, userId, timestamp })),
      );

      // Positional pairing: count i belongs to interaction i. Only entries that
      // COUNTED a view resolve to a number — everything else (a click, a
      // duplicate impression, a self-view) resolves to null and is left out, so
      // the map stays the honest "what changed" set rather than a mirror of the
      // request.
      const viewCounts: FeedPostViewCounts = {};
      counts.forEach((count, index) => {
        const entry = parsed.interactions[index];
        if (entry?.event !== 'impression' || count === null) return;
        viewCounts[entry.postUri] = count;
      });

      if (MtnConfig.promotion.enabled && allowsPaidPromotion(ageBandOf(req.user))) {
        await recordPromotionImpressions(
          userId,
          parsed.interactions.flatMap((entry) =>
            'postUri' in entry && entry.event === 'impression' && entry.feedDescriptor === 'for_you'
              ? [entry.postUri]
              : [],
          ),
          timestamp,
        );
      }

      const counted = Object.keys(viewCounts).length > 0;
      res.json({ success: true, ...(counted ? { viewCounts } : {}) });
    } catch (error) {
      logger.error('[MtnFeedController] recordInteraction error', error);
      res.status(500).json({ success: false, error: 'Failed to record interaction' });
    }
  }

  /**
   * POST /api/feed/mtn/interstitial-events
   *
   * What a viewer did with a recommendation CARD (impression / click / follow /
   * subscribe / use / dismiss / see-more).
   *
   * Deliberately NOT `recordInteraction` above: that route requires a `postUri`
   * and feeds POST ranking through `trackFeedInteractions`, so card engagement
   * sent there would corrupt author/topic affinity with engagement that never
   * touched a post. Card events land as low-cardinality counters and nothing
   * else — no ranking signal, no per-row documents.
   *
   * Synchronous: recording is an in-process counter increment, so telemetry can
   * never add latency or an I/O failure mode to the feed.
   */
  recordInterstitialEvent(req: AuthRequest, res: Response): void {
    try {
      // Same optional-auth contract as `recordInteraction`: the route runs under
      // `optionalAuth`, and a 401 here would spam anonymous feeds with failed
      // requests. Cards are only ever planned for authenticated viewers, so an
      // anonymous report has nothing to measure — no-op with a 200.
      if (!req.user?.id) {
        res.json({ success: true });
        return;
      }

      const parsed = parseInterstitialEvent(req.body);
      if (!parsed.ok) {
        res.status(400).json({ success: false, error: parsed.error });
        return;
      }

      recordInterstitialEvent(parsed.input);
      res.json({ success: true });
    } catch (error) {
      logger.error('[MtnFeedController] recordInterstitialEvent error', error);
      res.status(500).json({ success: false, error: 'Failed to record interstitial event' });
    }
  }
}

export const mtnFeedController = new MtnFeedController();
