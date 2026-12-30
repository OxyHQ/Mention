import {
  attachSocialFeedContext,
  eligibleSocialActors,
  eligibleSocialPostIds,
} from '../../../services/feed/socialFeedEvidence';
import { encodeChronoCursor, type ChronoAnchor } from '../../../utils/chronoCursor';
import { eligibleActivitySubscriptionAuthors } from '../../../services/notifications/activitySubscriptionInterest';
import { activitySubscriptionMatches } from '../activitySubscriptionMatches';
/**
 * Feed Engine
 *
 * The generic source → filter → rank/sort → slice → paginate pipeline that runs
 * a {@link FeedDefinition}. It GENERALIZES the bespoke `FeedAPI` classes:
 * `ForYouFeed`'s multi-source gather + ranked score-cursor pipeline and
 * `FollowingFeed`'s chronological pipeline are the two families reproduced here,
 * parameterized by the definition's {@link FeedExecution} profile. Every heavy
 * collaborator is REUSED unchanged: `feedRankingService`, `threadSlicingService`,
 * `postHydrationService`, `diversifyByAuthor`, the cursors, and
 * `FeedResponseBuilder`. No new query or scoring logic lives here.
 */

import {
  MtnConfig,
  type FeedPostSlice,
  type HydratedPost,
  type SlicedFeedResponse,
} from '@mention/shared-types';
import { getDiscoveryGateRolloutMode } from '../../../config';
import { gatherPromotionWeights, type RankedPromotion } from './sources/promotionSource';
import { promotionMultiplierFor } from '../../../services/feed/ranking/signals/promotion';
import { markRankedPromotions } from '../../../services/monetization/promotion/impressions';
import { feedRankingService } from '../../../services/feed/FeedRankingService';
import { feedSeenPostsService } from '../../../services/feed/FeedSeenPostsService';
import { loadViewerWatchProfile } from '../../../services/watch/videoSignals';
import { postHydrationService } from '../../../services/posts/PostHydrationService';
import { threadSlicingService } from '../../../services/posts/ThreadSlicingService';
import { FeedResponseBuilder } from '../../../utils/FeedResponseBuilder';
import { ScoreCursor, didCursorAdvance, rankingVersionFor } from '../CursorBuilder';
import { diversifyByAuthor } from '../diversifyByAuthor';
import { selectRankedPage } from '../selectRankedPage';
import { standaloneNumberIds, isStandaloneNumber } from '../recommendationEligibility';
import { capDiscoveryShare } from '../capDiscoveryShare';
import { interleaveOrientations, photoOrientationOf, sliceOrientation } from '../photos';
import {
  type RankedCandidate,
  readCandidateId,
  readCandidateScore,
  sliceAuthorKey,
  sliceCursorAnchor,
  sliceIsDiscovery,
  toRankedCandidate,
} from '../rankedCandidate';
import { logger } from '../../../utils/logger';
import {
  recordAuthorGateNeutral,
  recordDiscoveryGated,
  recordFederatedShare,
  recordFeedSourceFailed,
  originForFederation,
  recordRecommendationHeld,
  recordRecommendationRejected,
} from '../feedMetrics';
import { hasVideoReserve } from './videoReserve';
import { deferOverlap } from '../recommendation/pageOverlap';
import { recommendationExclusion } from '../recommendation/exclusions';
import { usesFriendEngagement } from '../definitions/socialInputs';
import { orderByOriginal, originalId } from '../recommendation/originalVariety';
import {
  canVaryRecommendations,
  isVariedPage,
  screensRecommendations,
  varietyUnitOf,
} from '../recommendation/policy';
import {
  originOf,
  spaceSocialPage,
  mixWindow,
  mixKey,
  MIX_HISTORY,
  type MixKey,
} from '../recommendation/windowMix';
import { PageVariety, selectVaried } from '../recommendation/pageVariety';
import { primaryBodies } from '../recommendation/postEvidence';
import { EMPTY_SCREEN, screenRecommendations } from '../recommendation/screenRecommendations';
import { viewerChoicePredicate } from '../recommendation/viewerChoice';
import {
  acceptsVisibleStory,
  interestWeight,
  presetWeight,
  readerInterests,
} from '../recommendation/interests';
import { viewerPreferenceFor, type ViewerPreference } from '../recommendation/viewerPreference';
import { applyQualityWeight } from '../recommendation/weigh';
import { resolveAuthorQuality } from '../authorQuality';
import { feedModuleRegistry, type FeedModuleRegistry } from './FeedModuleRegistry';
import type {
  CandidatePost,
  FeedDefinition,
  FeedEngineContext,
  FeedExecution,
  FilterModule,
  ModuleRef,
} from './types';

import { ApiError } from '../../../utils/error';
import { runWithFeedSource } from '../../../db/queryMetrics';
import { loadPostGateContent, loadPostRecords } from '../../../db/posts/postRepository';
import {
  findAcceptedCollaborations,
  findReferencesOutsideAudience,
} from '../../../db/posts/audienceReferences';
import { postAudienceAdmits } from '../feedLanguage';
import { isViewersStoredPost } from '../feedSafety';
import {
  rankedFeedSessionStore,
  rankedSessionBinding,
  isRankedSessionCursor,
  expiredFeedCursor,
  RANKED_SESSION_TTL_MS,
  RANKED_SESSION_MAX_SCANNED,
  type RankedFeedSession,
} from '../RankedFeedSession';

/**
 * Passes one ranked page may take to fill itself after rendering refused part of
 * what was chosen. A page that no longer fills after this many is returned short
 * with its cursor, so one request never walks a feed of withheld posts.
 */
const RANKED_PAGE_FILL_PASSES = 4;
/** How many pages' worth of slices one refill pass may choose to cover refusals. */
const RANKED_PAGE_FILL_MAX_TAKE = 2;

export interface FeedEngineRunOptions {
  cursor?: string;
  limit: number;
}

/**
 * Thread-slice only as far down the score order as one page can reach.
 *
 * Slicing reads every candidate's thread children and parents from the
 * database, and a ranked pool runs to hundreds of candidates while a page is
 * `limit` slices. A slice's contents depend only on the candidates ABOVE it, so
 * the first `limit + 1` slices of a prefix are exactly the first `limit + 1`
 * slices of the whole pool. The prefix starts at `2 * limit + 1` candidates
 * (thread grouping folds several into one slice, so a page needs more than
 * `limit`) and doubles only when it yields too few slices to fill the page and
 * say whether another follows.
 */
export async function sliceTopWindow(
  candidates: RankedCandidate[],
  limit: number,
  options: Parameters<typeof threadSlicingService.sliceFeed>[1],
): Promise<FeedPostSlice[]> {
  let window = Math.min(candidates.length, 2 * limit + 1);
  for (;;) {
    const { slices } = await threadSlicingService.sliceFeed(candidates.slice(0, window), options);
    if (slices.length > limit || window >= candidates.length) return slices;
    window = Math.min(candidates.length, window * 2);
  }
}

// Trending reads two distinct orders of public roots. Only skip a speculative
// window when a whole page can pass the variety rules without relaxing them.
// Keep room for rendering refusals and don't count posts seen in another tab.
async function hasTrendingReserve(
  candidates: readonly CandidatePost[],
  ctx: FeedEngineContext,
  limit: number,
  firstPage: boolean,
): Promise<boolean> {
  const minimum = limit + Math.ceil(limit / 4);
  if (candidates.length < minimum) return false;
  const seen = new Set(firstPage ? await ctx.seenPostIdsPrefetch : undefined);
  const allow = ctx.readerInterests?.pageFilter();
  const variety = new PageVariety(limit, !ctx.currentUserId);
  const chosen = viewerChoicePredicate(ctx);
  const authors = new Set<string>();
  let available = 0;
  let accepted = 0;
  for (const post of candidates) {
    if (seen.has(post.id) || (allow && !allow(post))) continue;
    available++;
    if (post.oxyUserId) authors.add(post.oxyUserId);
    if (accepted < limit) {
      const unit = { ...varietyUnitOf([post], post, chosen), source: originOf(post) };
      if (variety.judge(unit) === 'accept') {
        variety.add(unit);
        accepted++;
      }
    }
    if (available >= minimum && accepted >= limit && authors.size >= limit) return true;
  }
  return false;
}

function compareChronological(a: ChronoAnchor, b: ChronoAnchor): number {
  const delta = new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime();
  return delta || b.id.localeCompare(a.id);
}

// Keep each thread intact. Pagination follows the consumed candidates, so
// a withheld quote cannot be offered repeatedly on subsequent requests.
function visibleStories(slices: FeedPostSlice[], ctx: FeedEngineContext): FeedPostSlice[] {
  if (!ctx.readerInterests?.limitPolitics) return slices;
  return slices.filter((slice) => slice.items.every(({ post }) => acceptsVisibleStory(post, ctx)));
}

const EMPTY_RESPONSE: SlicedFeedResponse = {
  slices: [],
  items: [],
  hasMore: false,
  nextCursor: undefined,
  totalCount: 0,
};

/**
 * Mint the cursor that continues a popular-fallback page, on the same
 * `{engagementScore, createdAt, _id}` axis the popular sources sort by.
 *
 * Every key of that sort has to travel: the score, the `createdAt` that orders the
 * (very large) set of posts tied at the same score, and the id that makes the order
 * total. `asOf` is inherited from the incoming cursor so a pagination session keeps
 * one recency window, and `excludeIds` rolls forward so a page boundary survives
 * engagement counts changing underneath it.
 *
 * It is also STAMPED as the fallback's. The score it carries is an
 * `engagementScore`, while every other cursor on these feeds carries a
 * `finalScore`; without the stamp the ranked path compared the two as if they were
 * one quantity. See {@link ScoreCursorData.fromPopularFallback}.
 *
 * Returns `undefined` when the last item cannot supply a full key — better a feed
 * that stops than one that silently repeats or skips. Note the stamp rides in the
 * v1 metadata envelope, which `ScoreCursor.build` only emits for a valid `asOf`;
 * `asOf` is unconditional here (inherited, else now), so a minted cursor is always
 * stamped.
 */
function buildPopularCursor(
  last: CandidatePost | undefined,
  incomingCursor?: string,
  servedIds: string[] = [],
): string | undefined {
  if (!last) return undefined;

  const ranked = toRankedCandidate(last);
  if (!ranked) return undefined;
  const id = readCandidateId(ranked);

  const score = last.engagementScore;
  const createdAt = last.createdAt ? new Date(last.createdAt).getTime() : Number.NaN;
  if (typeof score !== 'number' || !Number.isFinite(score) || !Number.isFinite(createdAt)) {
    logger.warn('[FeedEngine] Popular fallback page cannot mint a keyset cursor', { id });
    return undefined;
  }

  const inherited = ScoreCursor.parse(incomingCursor);
  return ScoreCursor.build(score, id, {
    asOf: inherited?.asOf ?? Date.now(),
    tiebreakAt: createdAt,
    excludeIds: [...servedIds, ...(inherited?.excludeIds ?? [])],
    fromPopularFallback: true,
  });
}

/**
 * The reader's muted-lane predicate, or `undefined` when they have muted none.
 *
 * **Why it lives in the engine and not in a `FilterModule`.** A filter module only
 * runs if a definition LISTS it in `filters`, and `authorDefinition` declares
 * `filters: []` — so a reader's mute would silently not apply on the very surface
 * lanes are most visible, and every future definition would have to remember to
 * opt in. The engine is the one place every definition passes through.
 *
 * **Why an in-memory predicate and not a query `NOT IN` clause.** The muted set is
 * per-reader and tiny (empty for almost everyone). A clause would have to be
 * threaded into a dozen query builders, cannot be applied selectively by index,
 * and would still have to avoid `match.$or` (which the old `ChronoCursor.applyToQuery` clobbered). This
 * is a `Set.has` per candidate, and literally free — `undefined`, never called —
 * for a reader with no mutes.
 */
function buildMutedLanePredicate(
  ctx: FeedEngineContext,
): ((post: CandidatePost) => boolean) | undefined {
  const mutedLaneIds = ctx.mutedLaneIds;
  if (!mutedLaneIds || mutedLaneIds.length === 0) return undefined;
  const muted = new Set(mutedLaneIds);
  return (post) => {
    const laneId = post.laneId;
    return typeof laneId !== 'string' || !muted.has(laneId);
  };
}

/**
 * The reader's AUDIENCE predicate (`feedLanguage.ts`), or `undefined` when it
 * filters nothing: the reader's languages are unknown, or every source of the
 * definition is one the reader opened on purpose (`SourceModule.audienceExempt`:
 * a profile, saved posts).
 *
 * Every source states the same rule in SQL inside its LIMIT; this is the
 * always-on second line, for the same reason {@link buildMutedLanePredicate}
 * lives here: the engine is the one place every definition passes through, a
 * custom feed's sources and a ranked session's reloaded records included.
 *
 * A candidate passes when its own audience admits the reader (or the reader
 * wrote it) AND it is not a repost/quote of a post targeted away from them. The
 * second half needs the referenced posts' audiences, which a candidate does not
 * carry: one primary-key read for the candidates' referenced ids, and only for a
 * reader with known languages.
 */
async function buildAudiencePredicate(
  exempt: boolean,
  ctx: FeedEngineContext,
  candidates: readonly CandidatePost[],
): Promise<((post: CandidatePost) => boolean) | undefined> {
  if (exempt || !ctx.viewerBaseLanguages?.length) return undefined;
  const references = new Set<string>();
  // Targeted posts this reader is outside of: theirs only if they collaborate on
  // one, which a shell record (no authorship rows) cannot say by itself.
  const outsideOwn: string[] = [];
  for (const post of candidates) {
    if (post.boostOf) references.add(post.boostOf);
    if (post.quoteOf) references.add(post.quoteOf);
    if (!postAudienceAdmits(post, ctx)) outsideOwn.push(post.id);
  }
  const [outside, collaborated] = await Promise.all([
    findReferencesOutsideAudience(references, ctx),
    findAcceptedCollaborations(outsideOwn, ctx.currentUserId),
  ]);
  return (post) => {
    if (isViewersStoredPost(post, ctx.currentUserId) || collaborated.has(post.id)) return true;
    if (!postAudienceAdmits(post, ctx)) return false;
    return !(
      (post.boostOf && outside.has(post.boostOf)) ||
      (post.quoteOf && outside.has(post.quoteOf))
    );
  };
}

/**
 * The viewer's follow ids as a set, or `undefined` when there are none to build
 * one from.
 *
 * A function rather than an inline ternary at each construction site: the filters
 * that ask "does the viewer follow this author" run per CANDIDATE, so a context
 * that forgets the set silently downgrades them to a linear scan — or, for the
 * filters that have no array fallback, to "follows nobody".
 */
function followingSet(followingIds: string[] | undefined): ReadonlySet<string> | undefined {
  return followingIds ? new Set(followingIds) : undefined;
}

/** A gate filter paired with its module id, so a rejection can name its cause. */
type GateKeep = { id: string; keep: (post: CandidatePost) => boolean };

/**
 * The id of the FIRST filter to reject, or `undefined` when none do.
 *
 * First rather than all: the engine only needs a label for the `reason` metric,
 * and short-circuiting means a passing candidate runs no more predicates than it
 * has to. The offline harness deliberately diverges and collects EVERY rejecting
 * module — see `evaluateGate` in `scripts/evalFeedQuality` — because per-module
 * precision cannot be read off a first-match label.
 */
function firstRejection(keeps: readonly GateKeep[], post: CandidatePost): string | undefined {
  for (const { id, keep } of keeps) {
    if (!keep(post)) return id;
  }
  return undefined;
}

export class FeedEngine {
  constructor(private readonly registry: FeedModuleRegistry = feedModuleRegistry) {}

  async run(
    definition: FeedDefinition,
    context: FeedEngineContext,
    options: FeedEngineRunOptions,
  ): Promise<SlicedFeedResponse> {
    context = {
      ...context,
      activitySubscribedAuthorIds: eligibleActivitySubscriptionAuthors(
        context.activitySubscribedAuthorIds,
        context.userBehavior,
        [...(context.excludedAuthorIds ?? []), ...(context.viewerPrivacy?.blockedIds ?? [])],
      ),
    };
    const exec: FeedExecution = definition.execution ?? {};
    const { cursor, limit } = options;
    const parsedScoreCursor = ScoreCursor.parse(cursor);

    // Never compare an old in-flight ranking boundary against a new formula.
    if (
      cursor &&
      definition.mode === 'ranked' &&
      !exec.ordered &&
      !exec.preScored &&
      !isRankedSessionCursor(cursor) &&
      !parsedScoreCursor?.fromPopularFallback &&
      parsedScoreCursor?.rankingVersion !== rankingVersionFor(definition)
    )
      throw expiredFeedCursor();

    // Explore's source SQL score changed too. Old stateless boundaries cannot
    // be compared to the new ordering, even when current preferences are empty.
    if (
      cursor &&
      definition.id === 'explore' &&
      !isRankedSessionCursor(cursor) &&
      parsedScoreCursor?.rankingVersion !== rankingVersionFor(definition)
    )
      throw expiredFeedCursor();

    // Per-request engine context the modules read.
    const ctx: FeedEngineContext = {
      ...context,
      cursor,
      pageLimit: limit,
      readerInterests: readerInterests(definition.id, context),
      // Pinned on page one and carried in every next cursor, for EVERY ranked
      // feed rather than only the pre-scored one.
      //
      // Two readers, and they want it for different reasons. `exploreSource`
      // (pre-scored) uses it to freeze both ends of its candidate window so a
      // row cannot cross a page boundary as the clock moves. The cursor minted
      // below uses it as the gate on the v1 payload — without it a ranked page
      // continues under the LEGACY `score:id` form, which carries no
      // `excludeIds`.
      //
      // For You was in that second case, and it is the feed least able to afford
      // it: its scores are recomputed against a fresh `Date.now()` on every page
      // (recency decay, velocity, cold-start all read the wall clock) and its
      // engagement counts move underneath, so the `score < cursor.score` window
      // is applied to numbers that have shifted since the cursor was minted. The
      // only thing standing between a reader and a repeat was the seen set — a
      // 1000-id, 30-minute cache shared across for_you, videos and media, under
      // the most pressure exactly where the scroll is deepest. The bounded
      // rolling `excludeIds` guard now backs it up.
      //
      // Setting it for the ranked path changes no candidate window: the For You
      // lanes take their own `recencyStart()` and never read this, and
      // `exploreSource` is the only source that does.
      rankingAsOf: parsedScoreCursor?.asOf ?? Date.now(),
      // Built once here rather than inside a predicate: the filters that ask
      // "does the viewer follow this author" are evaluated per CANDIDATE, and the
      // follow list of an account that follows thousands would otherwise be
      // scanned linearly once per candidate in a 150-post pool.
      followingIdSet: followingSet(context.followingIds),
    };

    // Resolved ONCE per request. `getDiscoveryGateRolloutMode()` is not a cached
    // read — it re-parses the whole environment through zod on every call — and
    // both the pool gate and the popular fallback need the answer, so a
    // never-blank request was paying for it twice.
    const measureOnly = this.gateIsMeasureOnly(ctx);

    // Seen-post de-prioritization + watch-history video profile for ranked feeds.
    const watchProfilePromise =
      definition.id === 'videos' && ctx.currentUserId
        ? loadViewerWatchProfile(ctx.currentUserId)
        : undefined;

    if (exec.seenPosts && ctx.currentUserId) {
      const seenPostIds = [
        ...(await (ctx.seenPostIdsPrefetch ??
          feedSeenPostsService.getSeenPostIds(ctx.currentUserId))),
      ];
      if (parsedScoreCursor?.id && !seenPostIds.includes(parsedScoreCursor.id)) {
        seenPostIds.push(parsedScoreCursor.id);
        feedSeenPostsService
          .markPostsAsSeen(ctx.currentUserId, [parsedScoreCursor.id])
          .catch((e) => {
            logger.warn('[FeedEngine] Failed to mark cursor post as seen', e);
          });
      }
      ctx.seenPostIds = seenPostIds;
    }

    if (watchProfilePromise) {
      const watchProfile = await watchProfilePromise;
      if (watchProfile.completedPostIds.size > 0) {
        ctx.seenPostIds = Array.from(
          new Set([...(ctx.seenPostIds ?? []), ...watchProfile.completedPostIds]),
        );
      }
      if (watchProfile.preferredDurationBand) {
        ctx.preferredVideoDurationBand = watchProfile.preferredDurationBand;
      }
      if (watchProfile.watchedTopics.size > 0) {
        ctx.watchedVideoTopics = watchProfile.watchedTopics;
      }
      if (watchProfile.recentSeedIds.length > 0) {
        ctx.coWatchSeedIds = watchProfile.recentSeedIds;
      }
    }

    // Keep cursor exclusions even if the delivery cache has expired or failed.
    if (definition.mode === 'ranked') {
      ctx.seenPostIds = Array.from(
        new Set([
          ...(ctx.seenPostIds ?? []),
          ...(parsedScoreCursor?.excludeIds ?? []),
          ...(parsedScoreCursor ? [parsedScoreCursor.id] : []),
        ]),
      );
    }

    // New sessions are opt-in per preset. In-flight score cursors keep their
    // existing contract, and Redis outages on page one use that stateless path.
    if (
      isRankedSessionCursor(cursor) ||
      (!cursor && exec.sessionPagination && rankedFeedSessionStore.available())
    ) {
      if (!exec.sessionPagination || definition.mode !== 'ranked') throw expiredFeedCursor();
      return this.runRankedSession(definition, ctx, exec, cursor, limit, measureOnly);
    }

    // Anonymous popular-first presets serve the engagement-sorted source
    // directly. Home and Media rank their primary sources first. The fallback
    // returns the page in `items` with an EMPTY `slices` — see
    // `runPopularFallback`, because it makes a working feed look empty.
    if (
      definition.mode === 'ranked' &&
      exec.popularFallback &&
      !ctx.currentUserId &&
      !exec.anonymousRankedFirst
    ) {
      return this.runPopularFallback(
        definition,
        exec.popularFallback,
        ctx,
        exec,
        cursor,
        limit,
        measureOnly,
      );
    }

    // A cursor MINTED BY the fallback keeps the session in the fallback, for the
    // rest of that cursor chain. Once `neverBlank` handed the ranked path a
    // fallback cursor, it compared that cursor's `engagementScore` against
    // `finalScore`: a fallback anchor of 0 filtered out every ranked candidate,
    // and a high one made the window a no-op and silently restarted the ranked
    // feed at page ONE, with only the seen set between the viewer and the posts
    // they had just read.
    //
    // Staying is the right half of that choice, not just the safe one. The
    // alternative — resume ranked at page one and lean on the seen set — throws
    // away the only correct watermark anyone holds: the fallback's keyset is total
    // over `{engagementScore, createdAt, _id}` and walks forward with no repeats,
    // whereas the seen set is a bounded 30-minute cache (1000 ids, shared across
    // for_you/videos/media) that is under the most pressure exactly here, deep in a
    // scroll. Resuming would also re-run the full multi-lane ranked gather on every
    // subsequent page to reach the same fallback, since what emptied the ranked
    // pool has not changed between two adjacent requests.
    //
    // The door is one-way per CURSOR CHAIN, never per viewer: a refresh sends no
    // cursor and starts ranked at page one again.
    if (
      definition.mode === 'ranked' &&
      exec.popularFallback &&
      parsedScoreCursor?.fromPopularFallback
    ) {
      return this.runPopularFallback(
        definition,
        exec.popularFallback,
        ctx,
        exec,
        cursor,
        limit,
        measureOnly,
      );
    }

    if (definition.mode === 'chronological' && !exec.ordered) {
      return this.runChronological(definition, ctx, exec, cursor, limit, measureOnly);
    }

    const { pool } = await this.gatherPool(definition, ctx, exec, limit, measureOnly);

    // Phase 7: record the federated share of the merged candidate pool for this
    // feed (a gauge keyed by the base feed type). Non-empty guard avoids a
    // spurious 0 on an empty pool.
    if (pool.length > 0) {
      let federatedCount = 0;
      for (const post of pool) {
        if (originForFederation(post.federation) === 'federated') federatedCount += 1;
      }
      recordFederatedShare(definition.id, federatedCount / pool.length);
    }

    return definition.mode === 'ranked'
      ? this.finalizeRanked(
          definition,
          ctx,
          exec,
          pool,
          cursor,
          limit,
          parsedScoreCursor,
          measureOnly,
        )
      : this.finalizeChronological(ctx, exec, pool, cursor, limit, undefined, definition);
  }

  /**
   * Run every enabled source in parallel (soft-failing each to `[]`), then merge
   * in source order: dedupe by `_id`, drop candidates rejected by any always-on
   * filter `keep()` predicate, and bound to `exec.maxPool` when set. This
   * reproduces `gatherForYouCandidates`' merge → SFW-guard → cap loop for the For
   * You family and is a no-op merge for single-source feeds.
   *
   * DISCOVERY GATE (Phase 4a) — lane-scoped. Candidates from a NON-trusted
   * (discovery) source are additionally subjected to `definition.discoveryFilters`
   * and, when they pass, stamped with the opaque `_discovery = true` marker.
   * TRUSTED-source candidates (following / affinity / lists) skip the gate
   * entirely. Because trusted sources are listed FIRST and the merge dedupes by
   * `_id`, a post that appears in BOTH a trusted and a discovery lane is inserted
   * as the trusted (ungated, un-marked) copy — followed/affinity authors are never
   * gated. In SHADOW mode the gate is evaluated + counted but nothing is dropped.
   */
  /**
   * The viewer's social graph (following/followers) already resolved ONCE by
   * `loadViewerFeedContext`, packaged for `PostHydrationService` so hydration does
   * NOT re-fetch `getUserFollowing`/`getUserFollowers` from Oxy.
   *
   * Returns `undefined` — leaving hydration to its own live fetch — unless BOTH id
   * lists are present on the context. Only `loadViewerFeedContext` resolves the
   * full graph (it always sets `followerIds`, possibly to `[]`); a partial
   * context WITHOUT followers must fall back to the live fetch rather than
   * silently hydrate with an empty follower set. Anonymous
   * viewers (no `currentUserId`) never thread — hydration skips the viewer-graph
   * fetch entirely when there is no viewer.
   */
  private viewerGraphOption(
    ctx: FeedEngineContext,
  ): { followingIds: string[]; followerIds: string[] } | undefined {
    if (!ctx.currentUserId) return undefined;
    if (ctx.followingIds === undefined || ctx.followerIds === undefined) return undefined;
    return { followingIds: ctx.followingIds, followerIds: ctx.followerIds };
  }

  /**
   * The viewer's Oxy blocked/restricted lists already resolved ONCE by the
   * controller, packaged for `PostHydrationService` so hydration does NOT re-ask
   * Oxy for them — the privacy counterpart of {@link viewerGraphOption}, and it
   * matters more than the graph does because a For You page hydrates repeatedly:
   * measured 3 `getBlockedUsers` + 2 `getRestrictedUsers` per request, where the
   * honest number is one of each.
   *
   * Returns `undefined` — leaving hydration to its own live, fail-CLOSED fetch —
   * unless the controller put the resolved state on the context. Anonymous
   * viewers never thread; hydration skips the privacy fetch when there is no
   * viewer.
   */
  private viewerPrivacyOption(
    ctx: FeedEngineContext,
  ): { blockedIds: readonly string[]; restrictedIds: readonly string[] } | undefined {
    if (!ctx.currentUserId) return undefined;
    return ctx.viewerPrivacy;
  }

  /**
   * Whether the gate only MEASURES for this request: shadow measures everyone,
   * experiment enforces just the stable `gate-on` cohort (anonymous viewers stay
   * control), and enforce filters every discovery request.
   */
  private gateIsMeasureOnly(ctx: FeedEngineContext): boolean {
    const rolloutMode = getDiscoveryGateRolloutMode();
    return (
      rolloutMode === 'shadow' ||
      (rolloutMode === 'experiment' && ctx.discoveryGateBucket !== 'gate-on')
    );
  }

  private async gatherPool(
    definition: FeedDefinition,
    ctx: FeedEngineContext,
    exec: FeedExecution,
    limit: number,
    measureOnly: boolean,
    session?: RankedFeedSession,
  ): Promise<{
    pool: CandidatePost[];
    scanned: CandidatePost[];
    hasMore: boolean;
    scanLimit?: ChronoAnchor;
  }> {
    const cap = session ? Math.max(10, limit) : this.sourceCap(definition.mode, exec, limit);

    const boundaries: ChronoAnchor[] = [];
    if (ctx.chronological) ctx = { ...ctx, onScanLimit: (edge) => boundaries.push(edge) };
    const enabledSources = definition.sources.filter((ref) => ref.enabled);
    const results = await Promise.allSettled(
      enabledSources.map((ref, index) => {
        const source = this.registry.getSource(ref.module);
        if (!source) {
          logger.warn('[FeedEngine] Unknown source module; skipping', { module: ref.module });
          return Promise.resolve<CandidatePost[]>([]);
        }
        const key = `${index}:${ref.module}`;
        if (session?.exhaustedSources.includes(key)) return Promise.resolve<CandidatePost[]>([]);
        return runWithFeedSource(source.id, () =>
          source.gather(
            session ? { ...ctx, cursor: session.sourceCursors[key] } : ctx,
            ref.params ?? {},
            cap,
          ),
        );
      }),
    );

    // Counted before the page is judged, so the sources behind a 503 are measured
    // as well as the ones a page quietly went without.
    results.forEach((result, index) => {
      if (result.status === 'rejected')
        recordFeedSourceFailed(definition.id, enabledSources[index].module);
    });

    if (
      (!session && results.some((result) => result.status === 'rejected')) ||
      (session &&
        results.length &&
        results.every(
          (result, index) =>
            result.status === 'rejected' ||
            session.exhaustedSources.includes(`${index}:${enabledSources[index].module}`),
        ))
    ) {
      throw new ApiError(
        503,
        'Feed sources are temporarily unavailable',
        'FEED_SOURCE_UNAVAILABLE',
      );
    }

    const sourceResults: CandidatePost[][] = results.map((r, i) => {
      if (r.status === 'fulfilled') return r.value;
      logger.warn('[FeedEngine] Source failed; skipping', {
        module: enabledSources[i]?.module,
        error: r.reason,
      });
      return [];
    });

    if (session) {
      for (let index = 0; index < sourceResults.length; index += 1) {
        const ref = enabledSources[index];
        const key = `${index}:${ref.module}`;
        if (results[index].status !== 'fulfilled' || session.exhaustedSources.includes(key))
          continue;
        const rows = sourceResults[index];
        const last = rows[rows.length - 1];
        const previousCursor = session.sourceCursors[key];
        const source = this.registry.getSource(ref.module);
        if (last) {
          session.sourceCursors[key] =
            source?.pagination === 'popular'
              ? buildPopularCursor(last, session.sourceCursors[key])
              : source?.pagination === 'score'
                ? ScoreCursor.build(last.finalScore ?? 0, last.id, { asOf: session.asOf })
                : encodeChronoCursor(last.createdAt, last.id);
        }
        if (rows.length < cap || (last && session.sourceCursors[key] === previousCursor))
          session.exhaustedSources.push(key);
      }
    }

    // Consume a raw chronological window before filtering. Keep the overfetch
    // row for the next page, including when several timelines are merged.
    // Keep the first position and the last copy, without allocating a flat array and a pair per row.
    const byId = new Map<string, CandidatePost>();
    for (const rows of sourceResults) {
      for (const post of rows) byId.set(post.id, post);
    }
    const raw = Array.from(byId.values());
    // One membership index per window for both screening and merging (up to 5,000 previous IDs).
    const previouslyScanned = session ? new Set(session.scannedIds) : undefined;
    const poolNeedsTextMedia = this.needsTextMedia(definition.filters, ctx);
    const gateNeedsTextMedia = this.needsTextMedia(definition.discoveryFilters ?? [], ctx);
    // Independent reads over the same raw window: one wave of round trips.
    const primary =
      definition.id === 'for_you' || definition.id === 'explore' ? primaryBodies(raw) : undefined;
    const [bellMatches, gateViews, numberIds, screen, preference, bodies, audienceKeep] =
      await Promise.all([
        definition.id === 'for_you'
          ? activitySubscriptionMatches(raw, ctx)
          : new Map<string, string[]>(),
        this.prepareTextMediaViews(
          sourceResults.flatMap((rows, index) =>
            poolNeedsTextMedia ||
            (gateNeedsTextMedia && !this.registry.getSource(enabledSources[index].module)?.trusted)
              ? rows
              : [],
          ),
          [
            ...definition.filters,
            ...(sourceResults.some(
              (rows, index) =>
                rows.length && !this.registry.getSource(enabledSources[index].module)?.trusted,
            )
              ? (definition.discoveryFilters ?? [])
              : []),
          ],
        ),
        primary ? standaloneNumberIds(raw, primary) : new Set<string>(),
        screensRecommendations(definition)
          ? screenRecommendations(
              this.screenableCandidates(enabledSources, sourceResults, previouslyScanned),
              ctx,
              definition.id,
              primary,
            )
          : EMPTY_SCREEN,
        viewerPreferenceFor(definition, ctx),
        primary,
        buildAudiencePredicate(this.audienceExempt(enabledSources), ctx, raw),
      ]);
    const chronological = definition.mode === 'chronological' && !exec.ordered;
    // A merge can only consume the range every source has finished.
    // The usual overfetch takes precedence if it ends that range earlier.
    const edge = boundaries.sort(compareChronological)[0];
    const covered = edge ? raw.filter((post) => compareChronological(post, edge) <= 0) : raw;
    const scanned = chronological ? covered.sort(compareChronological).slice(0, cap - 1) : raw;
    const scanLimit = covered.length < cap ? edge : undefined;
    const scannedIds = chronological ? new Set(scanned.map((post) => post.id)) : undefined;
    const cursorExcluded = new Set(ScoreCursor.parse(ctx.cursor)?.excludeIds ?? []);

    // Always-on pool filters (safety, …) applied to EVERY candidate; the discovery
    // gate applies ONLY to non-trusted lanes (empty for feeds without a gate). The
    // discovery keeps carry their module id so a rejection can be attributed to the
    // exact filter (the `reason` metric label).
    const poolKeeps = this.resolveKeepPredicates(definition.filters, ctx);
    // The reader's own muted lanes ride alongside the definition's filters, so
    // they apply to EVERY definition — presets, author feeds, the lane tab
    // itself, ordered feeds, and both mount points (`/feed/mtn`
    // and `/feeds/:id/timeline`). `undefined` for a reader who muted nothing.
    const mutedLaneKeep = buildMutedLanePredicate(ctx);
    if (mutedLaneKeep) poolKeeps.push(mutedLaneKeep);
    // The reader's audience check, beside it for the same reason.
    if (audienceKeep) poolKeeps.push(audienceKeep);
    const gateKeeps = this.resolveGateKeeps(definition.discoveryFilters ?? [], ctx);
    const hasGate = gateKeeps.authorFree.length + gateKeeps.authorAware.length > 0;

    const maxPool = session ? undefined : exec.maxPool;

    const merged = new Map<string, CandidatePost>();
    // Collected ONLY when a second pass is going to run. Each entry keeps the
    // source module, which the merge would otherwise flatten away before the
    // `reason`/`source` metric labels are recorded.
    const needsAuthorPass = gateKeeps.authorAware.length > 0;
    const gated: Array<{ post: CandidatePost; source: string }> = [];
    let gatedCount = 0;
    const screenedOut = new Set<string>();
    for (let i = 0; i < sourceResults.length; i += 1) {
      const sourceModule = enabledSources[i].module;
      const trustedSource = this.registry.getSource(sourceModule)?.trusted === true;
      for (const post of sourceResults[i]) {
        if (definition.id === 'for_you') {
          post.activitySubscriptionAuthorIds = bellMatches.get(post.id) ?? [];
          post.activitySubscriptionMatch = post.activitySubscriptionAuthorIds.length > 0;
        }
        const isTrusted = trustedSource || post.activitySubscriptionMatch === true;
        const applyGate = !isTrusted && hasGate;
        if (maxPool !== undefined && merged.size >= maxPool) break;
        const id = post?.id;
        if (!id || numberIds.has(id) || merged.has(id) || previouslyScanned?.has(id)) continue;
        if (scannedIds && !scannedIds.has(id)) continue;
        if (definition.mode === 'ranked' && cursorExcluded.has(id)) continue;
        const gateView = gateViews.get(id) ?? post;
        if (poolKeeps.some((keep) => !keep(gateView))) continue;
        if (preference.excludes(post)) continue;
        // Before the candidate takes a pool slot, so a rejection backfills.
        const rejection = screen.rejected.get(id);
        if (rejection) {
          if (!screenedOut.has(id)) recordRecommendationRejected(rejection, definition.id);
          screenedOut.add(id);
          continue;
        }
        const body = screen.bodies.get(id) ?? bodies?.get(id);
        if (body !== undefined) post._recommendationText = body;
        if (ctx.readerInterests?.excludes(post, gateView)) continue;
        const weight = screen.weights.get(id);
        if (weight !== undefined) post._qualityWeight = weight;

        if (!isTrusted) post._discovery = true;
        if (applyGate) {
          const rejectedBy = firstRejection(gateKeeps.authorFree, gateView);
          if (rejectedBy) {
            gatedCount += 1;
            recordDiscoveryGated(rejectedBy, sourceModule, measureOnly);
            // Enforcing mode drops the candidate; measure-only keeps it.
            if (!measureOnly) continue;
          }
          // Mark every non-trusted candidate that survives (in measure-only mode,
          // that is all of them) so ranking's discovery-scoped signals read the lane.
          post._discovery = true;
          if (needsAuthorPass) gated.push({ post, source: sourceModule });
        }

        post._socialOnly = sourceModule === 'friendsEngaged';
        merged.set(id, post);
      }
      if (maxPool !== undefined && merged.size >= maxPool) break;
    }

    // SECOND GATE PASS — the filters that need to know something about the
    // candidate's ACCOUNT.
    //
    // They cannot run in the loop above, because the one thing they need is not on
    // the candidate: a post carries its author's id and nothing else until
    // hydration, which happens long after this. Resolving per candidate would be
    // the M+1 the summary cache exists to kill, so the pool is resolved once, here,
    // between the merge and ranking.
    //
    // It runs AFTER the `maxPool` cap rather than inside it, which does mean a
    // candidate rejected here leaves a hole the cap has already stopped
    // backfilling. That is the lesser of the two: resolving before the cap would
    // mean batching the whole pre-dedupe union of every lane, and moving the cap
    // after the gate would let rejected candidates spend pool slots.
    //
    // Nothing may be dropped after the page window is chosen (see
    // `finalizeRanked`), and this is comfortably before it.
    if (gated.length > 0) {
      const summaries = await resolveAuthorQuality(merged.values(), (post) => post.oxyUserId);
      if (summaries === undefined) {
        // The batch could not be resolved. Leave `authorSummaries` UNSET rather
        // than empty — see `resolveAuthorQuality` — and skip the pass entirely, so
        // the author-aware rules abstain for this request. Counted, because a rule
        // that silently stops having opinions looks exactly like a rule whose
        // candidates all pass.
        recordAuthorGateNeutral('no_map', definition.id);
      } else {
        ctx.authorSummaries = summaries;
        for (const { post, source } of gated) {
          const rejectedBy = firstRejection(gateKeeps.authorAware, gateViews.get(post.id) ?? post);
          if (!rejectedBy) continue;
          gatedCount += 1;
          recordDiscoveryGated(rejectedBy, source, measureOnly);
          if (!measureOnly) merged.delete(post.id);
        }
      }
    }

    // Independent eligible sources make the recommendation independent from
    // social consent. Merge this fact even when the social lane supplied first.
    for (let index = 0; index < sourceResults.length; index++) {
      if (enabledSources[index].module === 'friendsEngaged') continue;
      for (const candidate of sourceResults[index]) {
        const retained = merged.get(candidate.id);
        if (retained) retained._socialOnly = false;
      }
    }

    if (gatedCount > 0) {
      logger.info('[FeedEngine] discovery gate evaluated', {
        definition: definition.id,
        gated: gatedCount,
        measureOnly,
        bucket: ctx.discoveryGateBucket,
      });
    }

    return {
      pool: Array.from(merged.values()),
      scanned,
      hasMore: chronological && (covered.length >= cap || !!edge),
      scanLimit,
    };
  }

  /**
   * The candidates the recommendation screen judges: everything offered by a lane
   * that recommends strangers, minus what a lane the viewer chose also offered
   * (the merge keeps that copy) and what this session has already scanned.
   */
  private screenableCandidates(
    sources: ModuleRef[],
    results: CandidatePost[][],
    previouslyScanned: ReadonlySet<string> | undefined,
  ): CandidatePost[] {
    const chosenLane = sources.map((ref) => {
      const source = this.registry.getSource(ref.module);
      return source?.trusted === true && source.recommendsUnchosen !== true;
    });
    const chosen = new Set<string>();
    results.forEach((rows, index) => {
      if (chosenLane[index]) for (const post of rows) chosen.add(post.id);
    });
    return results.flatMap((rows, index) =>
      chosenLane[index]
        ? []
        : rows.filter((post) => !previouslyScanned?.has(post.id) && !chosen.has(post.id)),
    );
  }

  /**
   * Serve one page of a ranked session, filled to `limit` slices while the
   * session has more to give.
   *
   * A page is CHOSEN before it is rendered, and rendering can still refuse part
   * of it: hydration drops what this reader may not read (blocks, restrictions,
   * geo rules) and the reader's own politics preference withholds stories whose
   * public byline, link card or quoted post is political, none of which is known
   * until the post is hydrated. Those slices are spent, so the page would simply
   * come back short, or empty, while `hasMore` stayed true. Instead the engine
   * keeps drawing from the same session, asking each pass only for what the page
   * is still missing, until it is full, the session ends or the bound is reached.
   */
  private async runRankedSession(
    definition: FeedDefinition,
    context: FeedEngineContext,
    exec: FeedExecution,
    cursor: string | undefined,
    limit: number,
    measureOnly: boolean,
  ): Promise<SlicedFeedResponse> {
    const binding = rankedSessionBinding(definition, context, limit);
    const anonymousRankedFirst = !context.currentUserId && exec.anonymousRankedFirst === true;
    const state: RankedFeedSession = cursor
      ? await rankedFeedSessionStore.load(cursor, binding)
      : {
          binding,
          asOf: context.rankingAsOf ?? Date.now(),
          expiresAt: Date.now() + RANKED_SESSION_TTL_MS,
          pending: [],
          scannedIds: [],
          initialSeenIds: context.seenPostIds ?? [],
          deliveredIds: [],
          sourceCursors: {},
          exhaustedSources: [],
          phase:
            !context.currentUserId && exec.popularFallback && !anonymousRankedFirst
              ? 'popular'
              : 'ranked',
        };
    const slices: FeedPostSlice[] = [];
    const items: SlicedFeedResponse['items'] = [];
    let hasMore = false;
    let chosen = 0;
    for (let pass = 0; pass < RANKED_PAGE_FILL_PASSES; pass += 1) {
      const need = limit - slices.length;
      // The first pass chooses exactly a page. A refill sizes itself by how much
      // of what was chosen so far survived rendering, twice over so that a run of
      // refusals does not cost another pass, within a bound. Anything chosen
      // beyond the need returns to the session.
      const take =
        pass === 0
          ? limit
          : Math.min(
              limit * RANKED_PAGE_FILL_MAX_TAKE,
              Math.ceil((2 * need * chosen) / Math.max(1, slices.length)),
            );
      const page = await this.runRankedPass(
        definition,
        context,
        exec,
        state,
        !cursor,
        limit,
        need,
        take,
        measureOnly,
      );
      slices.push(...page.slices);
      items.push(...page.items);
      chosen += page.chosen;
      hasMore = page.hasMore;
      if (slices.length >= limit || !page.fillable) break;
    }
    // The state is final only now, so the session is written once, after the pass
    // that ended the page.
    const nextCursor = hasMore ? await rankedFeedSessionStore.save(state) : undefined;
    return { slices, items, totalCount: items.length, hasMore, nextCursor };
  }

  /**
   * One selection-and-render pass over the session `state`, which it advances in
   * place. Persist the unserved ranking window separately from source progress. A
   * page can now promote diversity/trusted content without stranding what it
   * deferred.
   *
   * `limit` is the page size the session is bound to and sizes what is read;
   * `need` is how many rendered slices the page is still missing and `take` how
   * many this pass chooses to get them.
   */
  private async runRankedPass(
    definition: FeedDefinition,
    context: FeedEngineContext,
    exec: FeedExecution,
    state: RankedFeedSession,
    firstPage: boolean,
    limit: number,
    need: number,
    take: number,
    measureOnly: boolean,
  ): Promise<{
    slices: FeedPostSlice[];
    items: SlicedFeedResponse['items'];
    hasMore: boolean;
    chosen: number;
    fillable: boolean;
  }> {
    const anonymousRankedFirst = !context.currentUserId && exec.anonymousRankedFirst === true;
    const allowFallback = exec.neverBlank === true || anonymousRankedFirst;
    const ctx: FeedEngineContext = {
      ...context,
      cursor: undefined,
      paginationSession: true,
      rankingAsOf: state.asOf,
    };
    const metadata = new Map(state.pending.map((item) => [item.id, item]));
    // Reader preferences and quality rulings do not depend on reloading
    // pending candidates. Start them with the data read on every page.
    const [records, excluded, preference] = await Promise.all([
      state.pending.length ? loadPostRecords(state.pending.map((item) => item.id)) : [],
      recommendationExclusion(definition, ctx),
      viewerPreferenceFor(definition, ctx),
    ]);
    let candidates: CandidatePost[] = records
      .filter((post) => post.status === 'published')
      .map((post) => ({
        ...post,
        finalScore: metadata.get(post.id)?.score ?? 0,
        _discovery: metadata.get(post.id)?.discovery === true,
        _socialOnly: metadata.get(post.id)?.socialOnly === true,
      }));
    const socialOnlyIds = candidates.filter((post) => post._socialOnly).map((post) => post.id);
    if (socialOnlyIds.length) {
      const eligible = await eligibleSocialPostIds(socialOnlyIds, ctx);
      const revoked = new Set(socialOnlyIds.filter((id) => !eligible.has(id)));
      candidates = candidates.filter((post) => !revoked.has(post.id));
      // A different lane may independently supply a revoked social candidate
      // later. Release its dedup ID while retaining a conservative scan budget.
      state.scannedIds = state.scannedIds.filter((id) => !revoked.has(id));
      state.retiredSocialCount = (state.retiredSocialCount ?? 0) + revoked.size;
    }
    // Reload records and reapply current quality/safety rules on every page.
    // Hydration below additionally rechecks ACLs, including blocked accounts.
    const poolKeeps = this.resolveKeepPredicates(definition.filters, ctx);
    const mutedLaneKeep = buildMutedLanePredicate(ctx);
    if (mutedLaneKeep) poolKeeps.push(mutedLaneKeep);
    // Reloaded records: an audience changed since the page was ranked applies now.
    const audienceKeep = await buildAudiencePredicate(
      this.audienceExempt(definition.sources.filter((ref) => ref.enabled)),
      ctx,
      candidates,
    );
    if (audienceKeep) poolKeeps.push(audienceKeep);
    const gates = this.resolveGateKeeps(definition.discoveryFilters ?? [], ctx);
    if (gates.authorAware.length && candidates.length)
      ctx.authorSummaries = await resolveAuthorQuality(candidates, (post) => post.oxyUserId);
    candidates = candidates.filter(
      (post) =>
        poolKeeps.every((keep) => keep(post)) &&
        (!post._discovery ||
          measureOnly ||
          !firstRejection([...gates.authorFree, ...gates.authorAware], post)),
    );
    const delivered = new Set(state.deliveredIds);
    candidates = candidates.filter(
      (post) =>
        !delivered.has(post.id) &&
        !excluded?.(post) &&
        (!(definition.id === 'for_you' || definition.id === 'explore') ||
          !isStandaloneNumber(post)),
    );

    const activeDefinition = (): FeedDefinition =>
      state.phase === 'popular' && exec.popularFallback
        ? { ...definition, sources: [{ module: exec.popularFallback, enabled: true }] }
        : definition;
    const exhausted = () =>
      activeDefinition()
        .sources.filter((ref) => ref.enabled)
        .every((ref, index) => state.exhaustedSources.includes(`${index}:${ref.module}`));

    // At most two new bounded source windows per request. Rejected windows keep
    // a continuation, never masquerade as the end of the source.
    const keepsPartialPage = screensRecommendations(definition);
    // A pre-scored source scores the same pool on every read. Ask for
    // two pages at once and only refill if screening left less than one
    // page (or the minimum selection window for a small request).
    const target = exec.preScored ? Math.max(10, limit) : limit * 3;
    // A localized first page may be competing with two other tabs for
    // the same authors. Give it another page of alternatives in this read.
    const pages = firstPage && ctx.viewerBaseLanguages?.length && ctx.seenPostIdsPrefetch ? 3 : 2;
    const localizedHead =
      definition.id === 'trending' &&
      state.phase === 'ranked' &&
      firstPage &&
      need === limit &&
      !!ctx.viewerBaseLanguages?.length;
    // When one network dominates a language, a larger reserve from that
    // network still cannot satisfy the diversity cap. Read both allocations
    // together, deduplicate once and screen the union. A short render can
    // still refill from the resulting cursors, as on subsequent pages.
    const combined = localizedHead && limit >= 10;
    const windows = combined ? 1 : 2;
    const sourceLimit = exec.preScored ? pages * limit : combined ? 2 * limit : limit;
    for (let scan = 0; scan < windows && candidates.length < target; scan += 1) {
      // After a rendering refusal we only need the replacements, not
      // another full page. Pending rows have just been reloaded and
      // screened. Check them before opening either source again.
      if (
        definition.id === 'trending' &&
        state.phase === 'ranked' &&
        (scan > 0 || take < limit) &&
        (await hasTrendingReserve(candidates, ctx, take, firstPage))
      )
        break;
      // A video session can carry a full screening reserve from its
      // previous page. Skip only speculative refills, leaving the source
      // cursor intact so older videos stay reachable on the next page.
      if (
        scan > 0 &&
        definition.id === 'videos' &&
        state.phase === 'ranked' &&
        hasVideoReserve(candidates, limit)
      )
        break;
      if (exhausted()) {
        if (
          candidates.length ||
          state.phase === 'popular' ||
          !exec.popularFallback ||
          !allowFallback
        )
          break;
        state.phase = 'popular';
        state.sourceCursors = {};
        state.exhaustedSources = [];
      }
      if (state.scannedIds.length + (state.retiredSocialCount ?? 0) >= RANKED_SESSION_MAX_SCANNED)
        throw expiredFeedCursor();
      ctx.seenPostIds = [
        ...new Set([...state.initialSeenIds, ...state.scannedIds, ...state.deliveredIds]),
      ];
      // `gatherPool` advances the session's source progress as it reads, so a
      // window lost part-way has to give it back.
      const progress = {
        sourceCursors: { ...state.sourceCursors },
        exhaustedSources: [...state.exhaustedSources],
      };
      try {
        const batch = await this.gatherPool(
          activeDefinition(),
          ctx,
          exec,
          sourceLimit,
          measureOnly,
          state,
        );
        const ranked =
          state.phase === 'popular' || exec.preScored
            ? batch.pool.map((post) => ({
                ...post,
                finalScore:
                  state.phase === 'popular' ? (post.engagementScore ?? 0) : (post.finalScore ?? 0),
              }))
            : await feedRankingService.rankPosts(batch.pool, ctx.currentUserId, {
                activitySubscribedAuthorIds: ctx.activitySubscribedAuthorIds,
                followingIds: ctx.followingIds,
                socialEngagerIds: eligibleSocialActors(ctx),
                userBehavior: ctx.userBehavior,
                feedSettings: ctx.feedSettings,
                enabledSignals: this.resolveEnabledSignalKeys(definition),
                authoritativeSignals: true,
                showSensitiveContent:
                  ctx.showSensitiveContent === true &&
                  definition.filters.some(
                    (ref) =>
                      ref.enabled &&
                      ref.module === 'safety' &&
                      ref.params?.allowViewerPreference === true,
                  ),
                preserveCandidates: true,
                rankingAsOf: state.asOf,
                seenPostIds: state.initialSeenIds,
                mutualIds: ctx.mutualIds,
                viewerBaseLanguages: ctx.viewerBaseLanguages,
                authorSummaries: ctx.authorSummaries,
                preferredVideoDurationBand: ctx.preferredVideoDurationBand,
                watchAnchorDurationBand:
                  ctx.watchAnchorDurationBand ??
                  batch.pool.find((post) => post._watchAnchorDurationBand)
                    ?._watchAnchorDurationBand,
              });
        state.scannedIds = [
          ...new Set([...state.scannedIds, ...batch.scanned.map((post) => post.id)]),
        ];
        candidates.push(
          ...ranked.filter((post) => !delivered.has(post.id)).map(applyQualityWeight),
        );
      } catch (error) {
        // A further window only refills: losing it must not lose the page a
        // recommendation surface already holds. The window is offered again.
        if (!keepsPartialPage || candidates.length === 0) throw error;
        state.sourceCursors = progress.sourceCursors;
        state.exhaustedSources = progress.exhaustedSources;
        logger.warn('[FeedEngine] Refill window failed; serving the collected page', {
          definition: definition.id,
          error: error instanceof Error ? error.message : String(error),
        });
        break;
      }
    }
    const promotions =
      definition.id === 'for_you' && state.phase === 'ranked'
        ? await gatherPromotionWeights(candidates, ctx)
        : new Map<string, RankedPromotion>();
    candidates = this.orderForReader(
      candidates,
      preference,
      promotions,
      presetWeight(definition.id, ctx),
    );
    candidates = [...new Map(candidates.map((post) => [post.id, post])).values()];
    if (ctx.readerInterests) {
      candidates = ctx.readerInterests.arrange(
        candidates.filter(ctx.readerInterests.pageFilter()),
        take,
        preference,
      );
    }
    if (
      firstPage &&
      (definition.id === 'explore' || definition.id === 'trending') &&
      ctx.seenPostIdsPrefetch
    ) {
      candidates = deferOverlap(candidates, await ctx.seenPostIdsPrefetch, take);
    }
    // The page is chosen from this order and the rest stays pending, so the mix
    // decides which orientations reach the page, not only where they sit on it.
    if (exec.orientationMix) candidates = interleaveOrientations(candidates, photoOrientationOf);

    // Slice the bounded pool, then select from the whole result. Deferred
    // candidates remain in `pending`, independent of the source watermark.
    const { slices } = await threadSlicingService.sliceFeed(candidates, {
      enableThreadGrouping: exec.threadGrouping !== false,
      enableReplyContext: exec.replyContext === true,
      maxSliceSize: MtnConfig.feed.maxSliceSize,
      viewerId: ctx.currentUserId,
      excludeFetched: excluded,
      audience: this.sliceAudience(definition, ctx),
    });
    const maxConsecutive = ctx.feedSettings?.diversity?.maxConsecutiveSameAuthor ?? 1;
    // Rank whole slices so that a fetched reply parent never defines the original.
    const vary = canVaryRecommendations(definition, ctx);
    const chosen = vary ? viewerChoicePredicate(ctx) : undefined;
    const byId = new Map(
      vary || exec.mixWindow ? candidates.map((post) => [post.id, post] as const) : [],
    );
    const anchorOf = (slice: FeedPostSlice) => byId.get(sliceCursorAnchor(slice)?.id ?? '');
    const byOriginal = chosen
      ? orderByOriginal(slices, anchorOf, chosen, state.previousOriginalIds)
      : slices;
    const shouldMix =
      exec.mixWindow &&
      ctx.feedSettings?.diversity?.enabled !== false &&
      (vary || !exec.recommendation);
    const keyOf = (slice: FeedPostSlice): MixKey => {
      const anchor = anchorOf(slice);
      if (!anchor) return { author: sliceAuthorKey(slice) };
      // A follow decides eligibility, not whether two stories cover the same
      // subject. For You can space them without filtering either one.
      const useStoredOnly = definition.id !== 'for_you' && (chosen?.(anchor) ?? true);
      return mixKey(anchor, useStoredOnly);
    };
    const ordered = shouldMix
      ? mixWindow(byOriginal, keyOf, take, state.previousMix, maxConsecutive)
      : byOriginal;
    let selected: FeedPostSlice[];
    let collapsed: FeedPostSlice[] = [];
    let reserve: FeedPostSlice | undefined;
    const variedPage = isVariedPage(definition, ctx, state.phase === 'popular');
    if (chosen && (variedPage || shouldMix)) {
      const varied = selectVaried(
        ordered,
        (slice) => {
          const anchor = shouldMix && anchorOf(slice);
          return {
            ...this.sliceVarietyUnit(slice, byId, chosen),
            source: anchor ? originOf(anchor) : undefined,
          };
        },
        take,
        !ctx.currentUserId,
        combined && variedPage,
      );
      reserve = varied.reserve;
      for (const reason of varied.held) recordRecommendationHeld(reason, definition.id);
      // Signed-in Home still reserves its followed share. Keep alternatives
      // beyond the inspected prefix available for the trusted floor.
      if (variedPage) {
        // Selection has already applied the author cap. If the pool forced
        // repeats, space them here instead of appending them all at the end.
        selected = diversifyByAuthor(varied.page, sliceAuthorKey, {
          maxConsecutive,
          maxPerAuthor: 0,
        });
      } else {
        const inspected = varied.page.length + varied.deferred.length + varied.duplicates.length;
        selected = selectRankedPage(
          [...varied.page, ...ordered.slice(inspected), ...varied.deferred],
          sliceAuthorKey,
          sliceIsDiscovery,
          take,
          exec.maxDiscoveryShare,
          maxConsecutive,
        );
      }
      collapsed = varied.duplicates;
    } else {
      selected = selectRankedPage(
        ordered,
        sliceAuthorKey,
        sliceIsDiscovery,
        take,
        exec.maxDiscoveryShare,
        maxConsecutive,
      );
    }
    // A single late refusal would otherwise reopen the pending pool, reload
    // all its contents and repeat hydration. The spare goes through exactly
    // the same access checks. An unused one is released below, like overfill.
    const toRender = reserve ? [...selected, reserve] : selected;
    const selectedIds = new Set(
      toRender.flatMap((slice) => slice.items.map((item) => item.post.id)),
    );
    // A collapsed copy is spent, like a delivered post: the next page must not
    // serve the text this one already showed under another author.
    const spentIds = new Set([
      ...selectedIds,
      ...collapsed.flatMap((slice) => slice.items.map((item) => item.post.id)),
    ]);
    state.deliveredIds = [...new Set([...state.deliveredIds, ...spentIds])];
    state.pending = candidates
      .filter((post) => !spentIds.has(post.id))
      .map((post) => ({
        id: post.id,
        score: post.finalScore ?? 0,
        discovery: post._discovery === true,
        socialOnly: post._socialOnly === true,
      }));
    const rendered = await postHydrationService.hydrateSlices(toRender, {
      viewerId: ctx.currentUserId,
      oxyClient: ctx.oxyClient,
      safetyRequester: ctx.safetyRequester,
      catalogReader: ctx.catalogReader,
      maxDepth: exec.hydrateMaxDepth ?? 0,
      includeLinkMetadata: 'feed',
      viewerGraph: this.viewerGraphOption(ctx),
      viewerPrivacy: this.viewerPrivacyOption(ctx),
      viewerLanguages: ctx.viewerLanguages,
      requestLanguages: ctx.requestLanguages,
    });
    const visible = visibleStories(rendered, ctx);
    // A refill pass may choose more than the page still needs, because it
    // expects some of it to be refused. What survives beyond that goes back to
    // the session, unspent and in the order it was chosen.
    const hydrated = visible.slice(0, need);
    const history = reserve ? hydrated : selected;
    if (shouldMix) {
      state.previousMix = [
        ...(state.previousMix ?? []),
        ...history.slice(-MIX_HISTORY).map(keyOf),
      ].slice(-MIX_HISTORY);
    }
    if (vary) {
      state.previousOriginalIds = history.flatMap((slice) => {
        const post = anchorOf(slice);
        return post ? [originalId(post)] : [];
      });
    }
    const released = new Set(
      visible.slice(need).flatMap((slice) => slice.items.map((item) => item.post.id)),
    );
    if (released.size) {
      state.deliveredIds = state.deliveredIds.filter((postId) => !released.has(postId));
      state.pending = [
        ...candidates
          .filter((post) => released.has(post.id))
          .map((post) => ({
            id: post.id,
            score: post.finalScore ?? 0,
            discovery: post._discovery === true,
            socialOnly: post._socialOnly === true,
          })),
        ...state.pending,
      ];
    }
    const hasMore =
      state.pending.length > 0 ||
      !exhausted() ||
      (state.phase === 'ranked' && allowFallback && Boolean(exec.popularFallback));
    if (usesFriendEngagement(definition)) await attachSocialFeedContext(hydrated, ctx);
    const items = FeedResponseBuilder.flattenSlicesToItems(hydrated);
    if (promotions.size)
      markRankedPromotions(
        items,
        promotions,
        new Set(selected.flatMap((slice) => sliceCursorAnchor(slice)?.id ?? [])),
      );
    if (exec.seenPosts && ctx.currentUserId) this.markSlicesSeen(ctx.currentUserId, hydrated);
    return {
      slices: hydrated,
      items,
      hasMore,
      chosen: selected.length,
      // The same phase can still supply more. A phase change ends the page: fresh
      // supply is never mixed with the popular continuation.
      fillable: state.pending.length > 0 || !exhausted(),
    };
  }

  /**
   * A session's candidates in the order this reader is served them. Their own
   * preference weighs the ORDER alone and never the score kept in the session, so
   * a post they were shown less of ranks by what they say today.
   */
  private orderForReader(
    candidates: CandidatePost[],
    preference: ViewerPreference,
    promotions: ReadonlyMap<string, RankedPromotion>,
    interest: (post: CandidatePost) => number = () => 1,
  ): CandidatePost[] {
    const ranks = new Map(
      candidates.map((post) => [
        post,
        (post.finalScore ?? 0) *
          preference.weight(post) *
          interest(post) *
          promotionMultiplierFor(promotions, post.id),
      ]),
    );
    return candidates.sort(
      (a, b) => (ranks.get(b) ?? 0) - (ranks.get(a) ?? 0) || b.id.localeCompare(a.id),
    );
  }

  /**
   * A thread slice as page variety sees it: every post counts against its author,
   * and the ranked post describes the text, story and topic. Slicing fetches
   * thread neighbours itself, so those are read off the slice rather than the pool.
   */
  private sliceVarietyUnit(
    slice: FeedPostSlice,
    candidates: ReadonlyMap<string, CandidatePost>,
    chosen: (post: CandidatePost) => boolean,
  ) {
    // A raw slice's items are the candidate records themselves (see `buildSlice`).
    const items = slice.items.map((item) => item.post as unknown as CandidatePost);
    const anchorId = sliceCursorAnchor(slice)?.id;
    const anchor = (anchorId ? candidates.get(anchorId) : undefined) ?? items[0];
    return varietyUnitOf(items, anchor, chosen);
  }

  /**
   * The stateless ranked page's variety: the same pool, reordered so the page is
   * taken from what fits, with deferred posts behind everything else (they fill a
   * page that would be short) and copies removed. Its cursor is a score boundary,
   * so there is nowhere to defer to: a held post that scores above that boundary
   * is not offered again in this scroll.
   */
  private varyRankedCandidates(
    definition: FeedDefinition,
    ctx: FeedEngineContext,
    candidates: RankedCandidate[],
    limit: number,
  ): RankedCandidate[] {
    const chosen = viewerChoicePredicate(ctx);
    const variety = new PageVariety(limit, !ctx.currentUserId);
    const accepted: RankedCandidate[] = [];
    const deferred: RankedCandidate[] = [];
    let judged = 0;
    // The caps are the PAGE's: once it is full, and one beyond it is known,
    // nothing more is judged.
    for (; judged < candidates.length && accepted.length <= limit; judged += 1) {
      const candidate = candidates[judged];
      const post = candidate as unknown as CandidatePost;
      const unit = varietyUnitOf([post], post, chosen);
      const verdict = variety.judge(unit);
      if (verdict === 'accept') {
        variety.add(unit);
        accepted.push(candidate);
        continue;
      }
      recordRecommendationHeld(verdict, definition.id);
      if (verdict !== 'duplicate') deferred.push(candidate);
    }
    return [...accepted, ...candidates.slice(judged), ...deferred];
  }

  /**
   * Resolve the `weightKey`s of a definition's ENABLED signal modules, forwarded
   * to `rankPosts` as `enabledSignals`. Preset feeds list only the always-on
   * signals (whose keys the ranking service composes unconditionally and ignores
   * for opt-in gating), so this is a no-op for them; a custom feed that enables an
   * OPT-IN signal (mediaBoost, positivity, …) turns that signal on here.
   */
  private resolveEnabledSignalKeys(definition: FeedDefinition): Set<string> {
    const keys = new Set<string>();
    for (const ref of definition.signals) {
      if (!ref.enabled) continue;
      const signal = this.registry.getSignal(ref.module);
      if (signal?.weightKey) keys.add(signal.weightKey);
    }
    return keys;
  }

  /** Resolve the in-memory `keep()` predicates of a set of enabled filter refs. */
  /**
   * Who the posts thread slicing FETCHES (continuations, reply parents) are
   * gated for: the reader, unless the feed is one they opened on purpose
   * (`audienceExempt`), or their languages are unknown.
   */
  private sliceAudience(
    definition: FeedDefinition,
    ctx: FeedEngineContext,
  ): FeedEngineContext | undefined {
    if (!ctx.viewerBaseLanguages?.length) return undefined;
    return this.audienceExempt(definition.sources.filter((ref) => ref.enabled)) ? undefined : ctx;
  }

  /**
   * Whether the audience check is skipped for these sources: only when EVERY one
   * is a page the reader opened on purpose (`SourceModule.audienceExempt`).
   */
  private audienceExempt(sources: readonly ModuleRef[]): boolean {
    return (
      sources.length > 0 &&
      sources.every((ref) => this.registry.getSource(ref.module)?.audienceExempt === true)
    );
  }

  private resolveKeepPredicates(
    refs: ModuleRef[],
    ctx: FeedEngineContext,
  ): Array<(post: CandidatePost) => boolean> {
    const keeps: Array<(post: CandidatePost) => boolean> = [];
    for (const ref of refs) {
      if (!ref.enabled) continue;
      const filter: FilterModule | undefined = this.registry.getFilter(ref.module);
      const keep = filter?.keep;
      if (keep) {
        const params = ref.params ?? {};
        keeps.push((post) => keep(post, ctx, params));
      }
    }
    return keeps;
  }

  private needsTextMedia(refs: ModuleRef[], ctx: FeedEngineContext): boolean {
    return refs.some((ref) => {
      if (!ref.enabled || !this.registry.getFilter(ref.module)?.needsTextMedia) return false;
      if (ref.params?.viewerGateTuning === true) {
        if (ref.module === 'minLength' && ctx.feedTuning?.forYou?.minLength?.enabled === false)
          return false;
        if (
          ref.module === 'lowEffortGate' &&
          ctx.feedTuning?.forYou?.lowEffortGate?.enabled === false
        )
          return false;
      }
      return true;
    });
  }

  /** Gate-only evidence; original shells stay deferred until final hydration. */
  private async prepareTextMediaViews(
    candidates: CandidatePost[],
    refs: ModuleRef[],
  ): Promise<Map<string, CandidatePost>> {
    const shells = new Map(
      candidates.filter((post) => post._unassembled).map((post) => [post.id, post]),
    );
    if (!shells.size) return new Map();
    const filters = refs
      .filter((ref) => ref.enabled)
      .map((ref) => this.registry.getFilter(ref.module));
    const evidence = await loadPostGateContent([...shells.keys()], undefined, {
      sources: filters.some((filter) => filter?.needsSources),
      variantAlt: filters.some((filter) => filter?.needsVariantAlt),
    });
    return new Map(
      [...shells].map(([id, post]) => [
        id,
        {
          ...post,
          content: { ...post.content, ...evidence.get(id) },
        },
      ]),
    );
  }

  /**
   * Like {@link resolveKeepPredicates} but pairs each predicate with its module id
   * — so a gate rejection can be attributed to the exact filter that caused it
   * (the `reason` metric label) — and SPLIT by whether the filter needs the
   * candidate's author.
   *
   * The split is what lets the engine skip the author batch entirely for a
   * definition whose gate asks nothing about accounts, which is every definition
   * that does not opt in. Evaluating `authorFree` first is not merely the cheaper
   * order — it is the only one the author-aware half can run in, since its input
   * is resolved between the two.
   */
  private resolveGateKeeps(
    refs: ModuleRef[],
    ctx: FeedEngineContext,
  ): { authorFree: GateKeep[]; authorAware: GateKeep[] } {
    const authorFree: GateKeep[] = [];
    const authorAware: GateKeep[] = [];
    for (const ref of refs) {
      if (!ref.enabled) continue;
      const filter: FilterModule | undefined = this.registry.getFilter(ref.module);
      const keep = filter?.keep;
      if (!keep) continue;
      const params = ref.params ?? {};
      const entry: GateKeep = { id: ref.module, keep: (post) => keep(post, ctx, params) };
      (filter.needsAuthor === true ? authorAware : authorFree).push(entry);
    }
    return { authorFree, authorAware };
  }

  private sourceCap(mode: FeedDefinition['mode'], exec: FeedExecution, limit: number): number {
    if (mode === 'chronological') {
      return Math.ceil(limit * (exec.overfetchMultiplier ?? 1)) + 1;
    }
    if (exec.ordered) return limit + 1;
    return limit * MtnConfig.feed.candidateMultiplier;
  }

  /**
   * Ranked finalize: rank (or accept pre-scored) → score-cursor page → thread
   * slice → author-diversity rerank → hydrate the page window → score cursor.
   * Mirrors `ForYouFeed.fetch` exactly (Videos/Media share the same pipeline).
   */
  private async finalizeRanked(
    definition: FeedDefinition,
    ctx: FeedEngineContext,
    exec: FeedExecution,
    pool: CandidatePost[],
    cursor: string | undefined,
    limit: number,
    parsedCursor: ReturnType<typeof ScoreCursor.parse>,
    measureOnly: boolean,
  ): Promise<SlicedFeedResponse> {
    if (exec.ordered) {
      return this.finalizeOrdered(ctx, exec, pool, limit);
    }

    let promotions: ReadonlyMap<string, RankedPromotion> = new Map();
    let deduped: RankedCandidate[];

    if (exec.preScored) {
      // The single source already computed + sorted `finalScore` and applied the
      // cursor; just dedupe, preserving the score-descending source order.
      const seen = new Set<string>();
      deduped = [];
      for (const post of pool) {
        const ranked = toRankedCandidate(post);
        if (!ranked) continue;
        const id = readCandidateId(ranked);
        if (id && !seen.has(id)) {
          seen.add(id);
          deduped.push(ranked);
        }
      }
    } else {
      // Older videos can still answer what the viewer is watching. Use gradual
      // decay on this bounded shelf while honoring the reader's explicit settings.
      const feedSettings = ctx.videoFilters?.relatedTo
        ? {
            ...ctx.feedSettings,
            recency: {
              halfLifeHours: 30 * 24,
              maxAgeHours: Number.POSITIVE_INFINITY,
              ...ctx.feedSettings?.recency,
            },
          }
        : ctx.feedSettings;
      const rankedPosts = await feedRankingService.rankPosts(pool, ctx.currentUserId, {
        activitySubscribedAuthorIds: ctx.activitySubscribedAuthorIds,
        followingIds: ctx.followingIds,
        socialEngagerIds: eligibleSocialActors(ctx),
        userBehavior: ctx.userBehavior,
        feedSettings,
        enabledSignals: this.resolveEnabledSignalKeys(definition),
        seenPostIds: ctx.seenPostIds,
        mutualIds: ctx.mutualIds,
        viewerBaseLanguages: ctx.viewerBaseLanguages,
        // Resolved by `gatherPool` when this feed's gate asks about accounts.
        // Absent otherwise, and ranking then resolves the set itself exactly as
        // it always has — so the request pays for one resolution either way.
        authorSummaries: ctx.authorSummaries,
        rankingAsOf: ctx.rankingAsOf,
        preferredVideoDurationBand: ctx.preferredVideoDurationBand,
        watchAnchorDurationBand:
          ctx.watchAnchorDurationBand ??
          pool.find((post) => post._watchAnchorDurationBand)?._watchAnchorDurationBand,
        authoritativeSignals: true,
        showSensitiveContent:
          ctx.showSensitiveContent === true &&
          definition.filters.some(
            (ref) =>
              ref.enabled && ref.module === 'safety' && ref.params?.allowViewerPreference === true,
          ),
      });
      // Read with the pool (`gatherPool`); this is the same answer.
      const preference = await viewerPreferenceFor(definition, ctx);
      if (definition.id === 'for_you') promotions = await gatherPromotionWeights(pool, ctx);
      const interest = definition.id === 'for_you' ? interestWeight(ctx) : () => 1;
      const ranked: RankedCandidate[] = [];
      for (const post of rankedPosts) {
        const weighed = applyQualityWeight(post);
        if (weighed.finalScore !== undefined) {
          const watchBoost = 1 + (weighed._watchRelatedness ?? 0) / 2;
          weighed.finalScore *=
            preference.weight(weighed) *
            interest(weighed) *
            watchBoost *
            promotionMultiplierFor(promotions, weighed.id);
        }
        const candidate = toRankedCandidate(weighed);
        if (candidate) ranked.push(candidate);
      }

      // Score order, and ONLY score order. The Videos feed used to sort
      // portrait-first above the score here; that made the page a prefix of
      // (portrait, score) rather than of score, and the cursor minted below is
      // score-descending — so a landscape video scoring above the page anchor was
      // pushed out of the window and then excluded by every later page's
      // `score < cursor` filter. Each request now reads one orientation's lane,
      // so there is no mix to order (`portraitBoost` remains a signal for custom
      // feeds).
      const sorted = ranked.sort((a, b) => {
        const diff = readCandidateScore(b) - readCandidateScore(a);
        if (Math.abs(diff) < MtnConfig.feed.scoreEpsilon) {
          return readCandidateId(b).localeCompare(readCandidateId(a));
        }
        return diff;
      });

      let filtered = sorted;
      // Only a cursor carrying THIS feed's own ranking score may bound it. A
      // fallback cursor carries an `engagementScore` on a wholly different scale,
      // and `run` already routes one back to the fallback rather than here — but a
      // definition that LOSES its `popularFallback` still receives in-flight
      // fallback cursors from clients, and the router has nowhere to send those.
      // So the refusal is stated where the comparison happens, not only upstream.
      if (parsedCursor && parsedCursor.score !== Infinity && !parsedCursor.fromPopularFallback) {
        filtered = sorted.filter((post) => {
          const postScore = readCandidateScore(post);
          const postId = readCandidateId(post);
          if (postScore < parsedCursor.score - MtnConfig.feed.scoreEpsilon) return true;
          if (Math.abs(postScore - parsedCursor.score) < MtnConfig.feed.scoreEpsilon) {
            return postId < parsedCursor.id;
          }
          return false;
        });
      }

      const uniqueMap = new Map<string, RankedCandidate>();
      for (const post of filtered) {
        const id = readCandidateId(post);
        if (id && !uniqueMap.has(id)) uniqueMap.set(id, post);
      }
      deduped = Array.from(uniqueMap.values());
    }

    if (ctx.readerInterests?.limitPolitics) {
      const byId = new Map(pool.map((post) => [post.id, post]));
      const accept = ctx.readerInterests.pageFilter();
      deduped = deduped.filter((ranked) => {
        const candidate = byId.get(ranked.id);
        return !candidate || accept(candidate);
      });
    }

    // Anonymous primary-first presets keep their existing popular inventory as
    // continuation. Other feeds retain the authenticated never-blank contract.
    const anonymousRankedFirst = !ctx.currentUserId && exec.anonymousRankedFirst === true;
    if (
      deduped.length === 0 &&
      exec.popularFallback &&
      (anonymousRankedFirst || (exec.neverBlank && ctx.currentUserId))
    ) {
      return this.runPopularFallback(
        definition,
        exec.popularFallback,
        ctx,
        exec,
        cursor,
        limit,
        measureOnly,
      );
    }

    if (isVariedPage(definition, ctx, false)) {
      deduped = this.varyRankedCandidates(definition, ctx, deduped, limit);
    }

    const rawSlices = await sliceTopWindow(deduped, limit, {
      enableThreadGrouping: exec.threadGrouping !== false,
      enableReplyContext: exec.replyContext === true,
      maxSliceSize: MtnConfig.feed.maxSliceSize,
      viewerId: ctx.currentUserId,
      excludeFetched: await recommendationExclusion(definition, ctx),
      audience: this.sliceAudience(definition, ctx),
    });

    // EVERY ranked page — pre-scored or ranked right here — continues under a
    // score-descending keyset minted from the page's own LOWEST anchor, so the
    // set a page serves has to be a PREFIX of the score order. A slice the page
    // skips while serving something below it scores above the cursor, and the
    // next page's `score < cursor` filter excludes it: it is never served, on
    // any page.
    //
    // Both reorderers below DEFER rather than drop — that is the contract each
    // one documents — but a deferral only survives if the deferred slice is
    // still inside the page window. So select the window FIRST and let them
    // permute within it. Reranking the whole pool and truncating afterwards is
    // what silently turns "deferred to the tail" into "dropped for good", since
    // deferred slices are exactly the ones scoring above the tail the cursor is
    // taken from.
    //
    // Pagination units are SLICES, not raw candidates: thread grouping can
    // collapse several candidates into one slice, so a candidate count would
    // advertise a phantom next page.
    const hasMore =
      rawSlices.length > limit ||
      (rawSlices.length > 0 && anonymousRankedFirst && Boolean(exec.popularFallback));
    // Mixed within the window only: the window is a prefix of the score order,
    // and the cursor below relies on that.
    const windowedSlices = exec.orientationMix
      ? interleaveOrientations(rawSlices.slice(0, limit), sliceOrientation)
      : rawSlices.slice(0, limit);
    let window = windowedSlices;
    if (exec.mixWindow && !ctx.currentUserId && canVaryRecommendations(definition, ctx)) {
      const byId = new Map(deduped.map((post) => [post.id, post as unknown as CandidatePost]));
      window = mixWindow(
        windowedSlices,
        (slice) => {
          const anchor = byId.get(sliceCursorAnchor(slice)?.id ?? '');
          return anchor ? mixKey(anchor, false) : { author: sliceAuthorKey(slice) };
        },
        limit,
      );
    }
    // The reader's own knob from `/settings/feed`, which nothing read until now:
    // it is validated and clamped to 1..10 on write and stored in its own column,
    // and `diversifyByAuthor` had no parameter it could reach. `undefined` leaves
    // the reranker at its default of 1, i.e. no two adjacent same-author slices.
    const diversifiedSlices = diversifyByAuthor(window, sliceAuthorKey, {
      ...(ctx.feedSettings?.diversity?.maxConsecutiveSameAuthor === undefined
        ? {}
        : { maxConsecutive: ctx.feedSettings.diversity.maxConsecutiveSameAuthor }),
    });

    // Phase 5: cap the discovery share of the page (For You sets
    // `maxDiscoveryShare`; every other feed leaves it unset → no-op). Runs AFTER
    // author diversification and INSIDE the page window, so the discovery
    // overflow it defers to the tail still lands on the page it was computed for.
    const pageSlices = capDiscoveryShare(
      diversifiedSlices,
      sliceIsDiscovery,
      exec.maxDiscoveryShare,
      limit,
    );

    const rendered = await postHydrationService.hydrateSlices(pageSlices, {
      viewerId: ctx.currentUserId,
      oxyClient: ctx.oxyClient,
      safetyRequester: ctx.safetyRequester,
      catalogReader: ctx.catalogReader,
      maxDepth: exec.hydrateMaxDepth ?? 0,
      includeLinkMetadata: 'feed',
      viewerGraph: this.viewerGraphOption(ctx),
      viewerPrivacy: this.viewerPrivacyOption(ctx),
      // The viewer's Oxy account locales, resolved ONCE by `loadViewerFeedContext`
      // and threaded here for the same reason `viewerGraph` is: without it
      // hydration resolves the viewer's identity a SECOND time to read them —
      // measured as a duplicate `starter_pack_members` CTE per feed request
      // whenever the Redis identity cache does not answer. `undefined` on a
      // context that never resolved them leaves hydration to its
      // own lookup, exactly as before.
      viewerLanguages: ctx.viewerLanguages,
      requestLanguages: ctx.requestLanguages,
    });

    const hydratedSlices = visibleStories(rendered, ctx);
    if (usesFriendEngagement(definition)) await attachSocialFeedContext(hydratedSlices, ctx);
    if (promotions.size)
      markRankedPromotions(
        FeedResponseBuilder.flattenSlicesToItems(hydratedSlices),
        promotions,
        new Set(pageSlices.flatMap((slice) => sliceCursorAnchor(slice)?.id ?? [])),
      );
    if (exec.seenPosts && ctx.currentUserId) {
      this.markSlicesSeen(ctx.currentUserId, hydratedSlices);
    }

    let sliceCursor: string | undefined;
    if (pageSlices.length > 0 && hasMore) {
      let anchorScore = Infinity;
      let anchorId: string | undefined;
      const pageAnchorIds: string[] = [];
      for (const slice of pageSlices) {
        const anchor = sliceCursorAnchor(slice);
        if (!anchor) continue;
        pageAnchorIds.push(anchor.id);
        if (
          anchor.score < anchorScore ||
          (anchor.score === anchorScore && (anchorId === undefined || anchor.id < anchorId))
        ) {
          anchorScore = anchor.score;
          anchorId = anchor.id;
        }
      }
      if (anchorId && anchorScore !== Infinity) {
        sliceCursor = ScoreCursor.build(
          anchorScore,
          anchorId,
          ctx.rankingAsOf === undefined
            ? undefined
            : {
                asOf: ctx.rankingAsOf,
                rankingVersion: rankingVersionFor(definition),
                // Keep a bounded rolling guard rather than only the cursor row.
                // Current-page ids come first so the most recent boundary is
                // always protected when the 100-id cap is reached.
                excludeIds: [...pageAnchorIds, ...(parsedCursor?.excludeIds ?? [])],
              },
        );
        if (!didCursorAdvance(sliceCursor, cursor)) {
          logger.warn('[FeedEngine] Ranked cursor did not advance', {
            cursor,
            nextCursor: sliceCursor,
          });
          sliceCursor = undefined;
        }
      }
    }

    return FeedResponseBuilder.buildSlicedResponse({
      slices: hydratedSlices,
      limit,
      previousCursor: cursor,
      cursorFromLastSlice: sliceCursor,
      hasMore,
    });
  }

  /** Scan bounded source windows so rejected posts cannot terminate a timeline. */
  private async runChronological(
    definition: FeedDefinition,
    ctx: FeedEngineContext,
    exec: FeedExecution,
    cursor: string | undefined,
    limit: number,
    measureOnly: boolean,
  ): Promise<SlicedFeedResponse> {
    const accepted: CandidatePost[] = [];
    let scanCursor = cursor;
    let hasMore = false;
    // Bound work even when every candidate is muted. An empty page still carries
    // the raw watermark, allowing the client to continue scanning.
    for (let batch = 0; batch < 5; batch += 1) {
      const result = await this.gatherPool(
        definition,
        { ...ctx, chronological: true, cursor: scanCursor },
        exec,
        limit,
        measureOnly,
      );
      const remaining = limit - accepted.length;
      const visible = result.pool.slice().sort(compareChronological);
      const deferred = visible.length > remaining;
      accepted.push(...visible.slice(0, remaining));
      hasMore = result.hasMore || deferred;
      // A partially filled page or source overfetch may produce more visible
      // rows than fit. Stop before those deferred rows, not at the raw scan tail:
      // otherwise the next request would permanently skip them. When every
      // visible row fits, consume the full raw watermark (including rejects).
      const last = deferred
        ? accepted[accepted.length - 1]
        : (result.scanLimit ?? result.scanned[result.scanned.length - 1]);
      const next = last ? encodeChronoCursor(last.createdAt, last.id) : undefined;
      if (!next || !didCursorAdvance(next, scanCursor)) {
        hasMore = false;
        break;
      }
      scanCursor = next;
      if (result.scanLimit || !hasMore || accepted.length >= limit) break;
    }
    return this.finalizeChronological(
      ctx,
      exec,
      accepted,
      cursor,
      limit,
      { hasMore, nextCursor: hasMore ? scanCursor : undefined },
      definition,
    );
  }

  /**
   * Chronological finalize: sort by recency, thread slice, hydrate, chrono
   * cursor. Mirrors `FollowingFeed.fetch` (Hashtag/Author/List/Topic share it).
   * The source has already applied the cursor + `_id`-sort + fetch limit; the
   * engine re-sorts by `createdAt` for multi-source unions and pages via the
   * overfetch flag.
   */
  private async finalizeChronological(
    ctx: FeedEngineContext,
    exec: FeedExecution,
    pool: CandidatePost[],
    cursor: string | undefined,
    limit: number,
    scan?: { hasMore: boolean; nextCursor: string | undefined },
    definition?: FeedDefinition,
  ): Promise<SlicedFeedResponse> {
    if (exec.ordered) {
      return this.finalizeOrdered(ctx, exec, pool, limit);
    }

    if (pool.length === 0 && !scan?.hasMore) return { ...EMPTY_RESPONSE };

    const sorted = pool.slice().sort(compareChronological);

    const fetchLimit = Math.ceil(limit * (exec.overfetchMultiplier ?? 1));
    const hasMore = scan?.hasMore ?? sorted.length > fetchLimit;
    const postsToProcess = scan ? sorted : hasMore ? sorted.slice(0, fetchLimit) : sorted;

    const { slices: rawSlices } = await threadSlicingService.sliceFeed(postsToProcess, {
      enableThreadGrouping: exec.threadGrouping !== false,
      enableReplyContext: exec.replyContext === true,
      maxSliceSize: MtnConfig.feed.maxSliceSize,
      viewerId: ctx.currentUserId,
      audience: definition ? this.sliceAudience(definition, ctx) : undefined,
    });

    // Social discovery timelines page by the unmodified chronological watermark.
    // Keep explicit most-recent subscriptions and profile/list timelines untouched.
    const display =
      exec.mixWindow && ctx.feedSettings?.diversity?.enabled !== false
        ? spaceSocialPage(
            rawSlices,
            sliceAuthorKey,
            ctx.feedSettings?.diversity?.maxConsecutiveSameAuthor,
          )
        : rawSlices;
    const hydratedSlices = await postHydrationService.hydrateSlices(display, {
      viewerId: ctx.currentUserId,
      oxyClient: ctx.oxyClient,
      safetyRequester: ctx.safetyRequester,
      catalogReader: ctx.catalogReader,
      maxDepth: exec.hydrateMaxDepth ?? 0,
      includeLinkMetadata: 'feed',
      viewerGraph: this.viewerGraphOption(ctx),
      viewerPrivacy: this.viewerPrivacyOption(ctx),
      viewerLanguages: ctx.viewerLanguages,
      requestLanguages: ctx.requestLanguages,
    });

    let nextCursor: string | undefined = scan?.nextCursor;
    if (!scan && postsToProcess.length > 0 && hasMore) {
      const last = postsToProcess[postsToProcess.length - 1];
      nextCursor = encodeChronoCursor(last.createdAt, last.id);
      if (!didCursorAdvance(nextCursor, cursor)) {
        logger.warn('[FeedEngine] Chronological cursor did not advance', { cursor, nextCursor });
        nextCursor = undefined;
      }
    }

    return FeedResponseBuilder.buildSlicedResponse({
      slices: hydratedSlices,
      limit,
      previousCursor: cursor,
      cursorFromLastSlice: nextCursor,
      hasMore,
    });
  }

  /**
   * Ordered finalize (Saved, Author-likes): the source returns the page's
   * candidates already in the correct order and stamps `_feedCursor` on the last
   * one when more pages exist. The engine hydrates them as flat items — no
   * ranking, no slicing.
   */
  private async finalizeOrdered(
    ctx: FeedEngineContext,
    exec: FeedExecution,
    pool: CandidatePost[],
    limit: number,
  ): Promise<SlicedFeedResponse> {
    if (pool.length === 0) return { ...EMPTY_RESPONSE };

    const page = pool.slice(0, limit);
    const nextCursor = page[page.length - 1]?._feedCursor;
    const hasMore = Boolean(nextCursor);

    const hydrated = await postHydrationService.hydratePosts(page, {
      viewerId: ctx.currentUserId,
      oxyClient: ctx.oxyClient,
      safetyRequester: ctx.safetyRequester,
      catalogReader: ctx.catalogReader,
      maxDepth: exec.hydrateMaxDepth ?? 0,
      includeLinkMetadata: 'feed',
      viewerGraph: this.viewerGraphOption(ctx),
      viewerPrivacy: this.viewerPrivacyOption(ctx),
      viewerLanguages: ctx.viewerLanguages,
      requestLanguages: ctx.requestLanguages,
    });

    if (exec.markSaved) {
      for (const post of hydrated) {
        if (post.viewerState) post.viewerState.isSaved = true;
      }
    }

    return {
      slices: [],
      items: hydrated,
      hasMore,
      nextCursor,
      totalCount: hydrated.length,
    };
  }

  /**
   * Popular fallback for the anonymous + never-blank paths (For You / Videos /
   * Media): serve the engagement-sorted popular source directly, hydrated as
   * flat items. The viewer is threaded through (`viewerId` + `viewerGraph`) when
   * there is one — the never-blank path arrives here authenticated, and hydrating
   * it as anonymous both stripped the reader's own engagement state and re-fetched
   * a social graph the context already held.
   *
   * ON THIS PATH THE POSTS ARE IN `items`, AND `slices` IS DELIBERATELY EMPTY.
   * Thread slicing is a personalized presentation concern, so a flat popular
   * page skips it. The consequence is worth stating because it has cost real
   * debugging time: a healthy fallback page looks like
   * `{ slices: [], items: [5 posts], hasMore: true }`, so anything measuring
   * `slices.length` reads a working feed as an empty one — and every OTHER
   * descriptor (`explore`, `trending`) does populate `slices`, which makes the
   * difference look like a bug in this feed rather than a property of this path.
   */
  private async runPopularFallback(
    definition: FeedDefinition,
    popularSourceId: string,
    ctx: FeedEngineContext,
    exec: FeedExecution,
    cursor: string | undefined,
    limit: number,
    measureOnly: boolean,
  ): Promise<SlicedFeedResponse> {
    const source = this.registry.getSource(popularSourceId);
    if (!source) {
      logger.warn('[FeedEngine] Popular fallback source missing', { module: popularSourceId });
      return { ...EMPTY_RESPONSE };
    }

    // The fallback is a RECOMMENDATION — it is what an anonymous reader sees, and
    // what a reader who scrolled past their own graph sees — so it answers to the
    // same gate the ranked path does. It cannot reuse `gatherPool`: this is the one
    // path that deliberately bypasses it (single source, no merge, no ranking).
    const gateKeeps = this.resolveGateKeeps(definition.discoveryFilters ?? [], ctx);
    const gateAll = [...gateKeeps.authorFree, ...gateKeeps.authorAware];
    const gateActive = gateAll.length > 0 && !measureOnly;

    // SCAN TO FILL, rather than filter inside a fixed `limit`-wide window.
    // Dropping candidates from a window sized exactly to the page is how a feed
    // starts serving short pages that look like the end of the feed. Overfetch,
    // then walk in SOURCE ORDER until `limit` survive, and report how far the walk
    // got — which is what `hasMore` and the cursor have always described here.
    //
    // A recommendation surface reads further windows while its rules and variety
    // still leave the page short, each continuing where the walk stopped.
    const screens = screensRecommendations(definition);
    const quality = MtnConfig.feed.recommendationQuality;
    const multiplier = Math.max(
      gateActive ? MtnConfig.feed.sliceOverfetchMultiplier : 1,
      screens ? quality.overfetchMultiplier : 1,
    );
    const fetch = Math.ceil(limit * multiplier) + 1;
    const maxWindows = screens ? quality.maxScanWindows : 1;
    const variety = isVariedPage(definition, ctx, true)
      ? new PageVariety(limit, !ctx.currentUserId)
      : undefined;
    const chosen = viewerChoicePredicate(ctx);

    // The ONE path that never passes through `gatherPool`, so the reader's muted
    // lanes have to be applied here too — `neverBlank` reaches it from an
    // authenticated ranked feed, which is exactly the reader who has mutes.
    const mutedLaneKeep = buildMutedLanePredicate(ctx);
    const preference = await viewerPreferenceFor(definition, ctx);
    const page: CandidatePost[] = [];
    const pageFilter = ctx.readerInterests?.pageFilter();
    const lowerOnPage = new Set<string>();
    /** Over a variety cap: they fill the page only if nothing else can. */
    const deferred: CandidatePost[] = [];
    /** The last row the walk consumed, which the cursor continues after. */
    let anchor: CandidatePost | undefined;
    let windowCursor = cursor;
    let hasMore = false;

    /** One source window and everything needed to judge it. */
    const readWindow = async (from: string | undefined) => {
      const candidates = await runWithFeedSource(source.id, () =>
        source.gather({ ...ctx, cursor: from, pageLimit: limit }, {}, fetch),
      );
      // The gate's author-aware half needs the authors of the fetched window. One
      // batch, and fail-soft: an empty map leaves every author-aware filter
      // neutral. It, the gate's text/media evidence, the standalone-number probe
      // and the recommendation screen are independent reads of the same window,
      // so they share one wave of round trips.
      const needsAuthors = gateKeeps.authorAware.length > 0 && candidates.length > 0;
      const primary =
        definition.id === 'for_you' || definition.id === 'explore'
          ? primaryBodies(candidates)
          : undefined;
      const [gateViews, authorSummaries, numberIds, screen, bodies, audienceKeep] =
        await Promise.all([
          this.prepareTextMediaViews(
            this.needsTextMedia(definition.discoveryFilters ?? [], ctx) ? candidates : [],
            definition.discoveryFilters ?? [],
          ),
          needsAuthors ? resolveAuthorQuality(candidates, (post) => post.oxyUserId) : undefined,
          primary ? standaloneNumberIds(candidates, primary) : new Set<string>(),
          screens ? screenRecommendations(candidates, ctx, definition.id, primary) : EMPTY_SCREEN,
          primary,
          // The popular source states the audience in SQL; this is the same second line.
          buildAudiencePredicate(false, ctx, candidates),
        ]);
      if (needsAuthors) ctx.authorSummaries = authorSummaries;
      return { candidates, gateViews, numberIds, screen, bodies, audienceKeep };
    };

    for (let window = 0; window < maxWindows; window += 1) {
      let read: Awaited<ReturnType<typeof readWindow>>;
      try {
        read = await readWindow(windowCursor);
      } catch (error) {
        // A further window only refills. With something collected, serve it: the
        // cursor stays after the last row consumed, so the lost window is next.
        if (window === 0 || page.length + deferred.length === 0) throw error;
        recordFeedSourceFailed(definition.id, popularSourceId);
        logger.warn('[FeedEngine] Refill window failed; serving the collected page', {
          definition: definition.id,
          error: error instanceof Error ? error.message : String(error),
        });
        break;
      }
      const { candidates, gateViews, numberIds, screen, bodies, audienceKeep } = read;

      let scanned = 0;
      for (const post of candidates) {
        if (page.length >= limit) break;
        scanned += 1;
        if (numberIds.has(post.id)) continue;
        if (mutedLaneKeep && !mutedLaneKeep(post)) continue;
        if (audienceKeep && !audienceKeep(post)) continue;
        if (preference.excludes(post)) continue;
        const rejection = screen.rejected.get(post.id);
        if (rejection) {
          recordRecommendationRejected(rejection, definition.id);
          continue;
        }
        const rejectedBy = firstRejection(gateAll, gateViews.get(post.id) ?? post);
        if (rejectedBy) {
          recordDiscoveryGated(rejectedBy, popularSourceId, measureOnly);
          if (!measureOnly) continue;
        }
        const body = screen.bodies.get(post.id) ?? bodies?.get(post.id);
        if (body !== undefined) post._recommendationText = body;
        if (ctx.readerInterests?.excludes(post, gateViews.get(post.id))) continue;
        if (pageFilter && !pageFilter(post)) continue;
        if (screen.weights.has(post.id)) lowerOnPage.add(post.id);
        if (variety) {
          const unit = varietyUnitOf([post], post, chosen);
          const verdict = variety.judge(unit);
          if (verdict !== 'accept') {
            recordRecommendationHeld(verdict, definition.id);
            if (verdict !== 'duplicate') deferred.push(post);
            continue;
          }
          variety.add(unit);
        }
        page.push(post);
      }

      // `gather` never returns more than `fetch`, so a short window means the
      // source ran out. Anything else means there is more to come — either the
      // scan stopped early because the page filled, or it consumed a full window.
      // Without the second case a gate that rejects heavily would fill a short
      // page, reach the end of the fetched window, and report the end of the FEED,
      // which no cursor could then get past.
      hasMore = candidates.length >= fetch || scanned < candidates.length;
      const consumed = candidates[scanned - 1];
      if (consumed) anchor = consumed;
      if (page.length >= limit || !hasMore || !consumed) break;
      const next = buildPopularCursor(
        consumed,
        windowCursor,
        page.map((post) => post.id),
      );
      if (!next || !didCursorAdvance(next, windowCursor)) break;
      windowCursor = next;
    }

    page.push(...deferred.slice(0, limit - page.length));

    // Continue on the axis the source SORTED on. This used to emit a bare
    // ObjectId, which the popular sources then either ignored outright (so every
    // page was page one, forever) or applied as an `_id` bound under an engagement
    // sort — repeating high-engagement posts while permanently skipping newer,
    // less-engaged ones. `asOf` is carried forward so the recency window cannot
    // shift under an in-progress pagination session, and `excludeIds` keeps the
    // page boundary stable while engagement counts move underneath it.
    //
    // `hasMore` and the cursor are BOTH taken from how far the SCAN got, not from
    // what survived it — they describe how far this request consumed the SOURCE,
    // and a dropped post must not be mistaken for reaching the end of it.
    const nextCursor = hasMore
      ? buildPopularCursor(
          anchor,
          cursor,
          page.map((post) => post.id),
        )
      : undefined;
    // Spacing only: the page is the same set, with an author's posts apart.
    const mixed =
      variety && exec.mixWindow && !ctx.currentUserId
        ? mixWindow(page, (post) => mixKey(post, false), limit)
        : page;
    const spaced = variety ? diversifyByAuthor(mixed, (post) => post.oxyUserId ?? undefined) : page;
    // This path pages on the source's keyset, so what the reader wants less of
    // moves to the end of ITS page: held back, it would fall behind the cursor.
    const lowered = new Set(
      spaced.filter((post) => lowerOnPage.has(post.id) || preference.weight(post) < 1),
    );
    const ordered = [...spaced.filter((post) => !lowered.has(post)), ...lowered];

    const rendered = await postHydrationService.hydratePosts(ordered, {
      // The authenticated never-blank path reaches here too, and hydrating it as
      // anonymous stripped the viewer's own like/save/boost state off every post
      // in the fallback page.
      viewerId: ctx.currentUserId,
      oxyClient: ctx.oxyClient,
      safetyRequester: ctx.safetyRequester,
      catalogReader: ctx.catalogReader,
      maxDepth: exec.hydrateMaxDepth ?? 0,
      includeLinkMetadata: 'feed',
      // Thread the graph `loadViewerFeedContext` already resolved, exactly as the
      // four other hydration sites in this file do. Without it the authenticated
      // never-blank path — a reader deep enough into For You to exhaust the unseen
      // pool, which is the common deep-scroll case, not an edge one — re-fetched
      // `getUserFollowing` + `getUserFollowers` from Oxy per page while the answer
      // was already sitting on `ctx`. `viewerGraphOption` returns `undefined`
      // whenever the context is partial or the viewer is
      // anonymous, so this cannot hydrate against an empty follower set.
      viewerGraph: this.viewerGraphOption(ctx),
      viewerPrivacy: this.viewerPrivacyOption(ctx),
      viewerLanguages: ctx.viewerLanguages,
      requestLanguages: ctx.requestLanguages,
    });

    const hydrated = rendered.filter((post) => acceptsVisibleStory(post, ctx));
    // A fallback page counts as seen exactly like a ranked one. Without this the
    // seen set never grows on this path, so the next fallback page can legitimately
    // re-serve the same posts even with the cursor fixed.
    if (ctx.currentUserId) {
      this.markPostsSeen(ctx.currentUserId, hydrated);
    }

    return {
      slices: [],
      items: hydrated,
      hasMore,
      nextCursor,
      totalCount: hydrated.length,
    };
  }

  /** Mark every hydrated post in the emitted slices as seen (fire and forget). */
  private markSlicesSeen(userId: string, slices: SlicedFeedResponse['slices']): void {
    const posts: HydratedPost[] = [];
    for (const slice of slices) {
      for (const item of slice.items) {
        if (item.post) posts.push(item.post);
      }
    }
    this.markPostsSeen(userId, posts);
  }

  /**
   * Mark an emitted page as seen (fire and forget). Shared by the sliced path and
   * the popular fallback, which emits a flat `items[]` and no slices — both have to
   * grow the same seen set or the fallback can re-serve what it just showed.
   */
  private markPostsSeen(userId: string, posts: readonly HydratedPost[]): void {
    const postIds: string[] = [];
    for (const post of posts) {
      const id = post.id?.toString();
      if (id && id !== 'undefined' && id !== 'null') postIds.push(id);
    }
    if (postIds.length > 0) {
      feedSeenPostsService.markPostsAsSeen(userId, postIds).catch((e) => {
        logger.warn('[FeedEngine] Failed to mark posts as seen', e);
      });
    }
  }
}

export const feedEngine = new FeedEngine();
