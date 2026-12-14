import type { RequestLanguages } from '../../utils/viewerLanguage';
/**
 * RecommendationService — Mention's `/recommendations` business logic.
 *
 * Responsibilities:
 *  - Resolve the viewer's exclusion set (blocked + muted + restricted + self).
 *  - Serve a per-viewer Redis cache (never shared between anon and authed).
 *  - Rank via {@link OxyRankingClient}, forwarding the viewer for personalization.
 *  - Fail loudly: a ranking failure is logged with the round trip that failed
 *    and thrown, so the client retries instead of caching an empty page. Oxy
 *    timing out or answering 5xx is a warning (the 503 is the designed
 *    degradation); anything else is an error.
 *
 * Hydration: the ranking client already maps each item to Mention's frontend
 * DTO (final avatar URL, canonical `name.displayName`), so this service does not
 * re-resolve users. It only enforces the exclusion set and caching.
 */

import { rankTopicProfiles } from './topicProfiles';
import { isRecord } from '@mention/shared-types';
import { resolvePageLimit } from '@oxy.so/utils/paging';
import { getRedisClient } from '../../utils/redis';
import { logger } from '../../utils/logger';
import {
  oxyRankingClient,
  type OxyRankingClient,
  type RankedProfile,
  type RecommendationBoostInput,
  type RecommendationExcludeType,
} from './OxyRankingClient';
import {
  contentAffinityService,
  type ContentAffinityService,
  type ContentCandidate,
  type GetContentCandidatesOptions,
} from './ContentAffinityService';
import { getMentionOxyClientId } from '../../utils/oxyHelpers';
import { ForegroundRankingError } from '../accounts/ForegroundOxyProfileClient';
import { UserPrivacyManager } from '../../mtn/UserPrivacyManager';
import type { OxyClient } from '../../utils/privacyHelpers';
import { encodeOffsetCursor } from '../../utils/offsetCursor';

/** Default page size when the caller omits `limit`. */
export const DEFAULT_RECOMMENDATION_LIMIT = 20;

/** Hard cap on page size regardless of the caller's `limit`. */
export const MAX_RECOMMENDATION_LIMIT = 50;

const RECOMMENDATION_LIMIT_BOUNDS = {
  fallback: DEFAULT_RECOMMENDATION_LIMIT,
  max: MAX_RECOMMENDATION_LIMIT,
};

/**
 * Hard cap on the pagination offset. Bounds how deep a caller may scan into the
 * ranked list so a hostile/buggy client cannot request an arbitrarily large
 * offset (which Oxy would translate into a deep skip over the candidate union).
 * Generous enough for real "who to follow" infinite scroll (e.g. 50 pages of 20
 * or 20 pages of 50).
 */
export const MAX_RECOMMENDATION_OFFSET = 1000;

/** Per-viewer cache TTL (seconds). Short so personalization stays fresh. */
const CACHE_TTL_SECONDS = 90;

/** Redis key namespace for cached recommendation pages. */
const CACHE_PREFIX = 'rec:v1:';

/** Redis key namespace for the viewer-independent newest-people pages. */
const NEWEST_CACHE_PREFIX = 'rec:newest:v1:';

/** Inputs accepted by {@link RecommendationService.getRecommendations}. */
export interface GetRecommendationsInput {
  /** One short, non-paginated set of topic chips for the welcome. */
  topic?: string;
  requestLanguages?: RequestLanguages;
  /** Viewer's Oxy user id, or undefined when logged out. */
  viewerId?: string;
  /**
   * Authenticated request-scoped Oxy client. Required to resolve the viewer's
   * Oxy-owned blocks/restrictions without a shared mutable singleton.
   */
  oxyClient?: OxyClient;
  foregroundRankingClient?: import('../accounts/ForegroundOxyProfileClient').ForegroundProfileReader;
  /** Requested page size (clamped to [1, MAX_RECOMMENDATION_LIMIT]). */
  limit?: number;
  /** Pagination offset (clamped to [0, MAX_RECOMMENDATION_OFFSET]). */
  offset?: number;
  /** User types to exclude (parsed from the `excludeTypes` CSV query param). */
  excludeTypes?: RecommendationExcludeType[];
}

/**
 * Response payload of a successful page. The pagination
 * fields drive the frontend's infinite scroll: `hasMore` gates the next fetch
 * and `nextCursor`/`nextOffset` address the next page. Both `nextCursor` and
 * `nextOffset` are `null` whenever `hasMore` is `false`.
 */
export interface RecommendationsResult {
  recommendations: RankedProfile[];
  /** Opaque cursor for the next page; pass back as `?cursor=`. Null at the end. */
  nextCursor: string | null;
  /** Numeric offset for the next page; pass back as `?offset=`. Null at the end. */
  nextOffset: number | null;
  /** Whether another page may exist after this one. */
  hasMore: boolean;
}

/**
 * Oxy could not rank this page. Surfaced as a failure rather than an empty
 * page: an empty 200 reads as "nobody to suggest", the client caches it for
 * the query's stale time, and the surface stays blank long after Oxy recovered.
 */
export class RecommendationsUnavailableError extends Error {
  constructor() {
    super('RECOMMENDATIONS_UNAVAILABLE');
    this.name = 'RecommendationsUnavailableError';
  }
}

/**
 * Shape one upstream page into the paginated response. A FULL upstream page
 * (`rawCount >= limit`) implies a next page may exist. The cursor advances by
 * the raw count Oxy returned (NOT the mapped `profiles.length`) so dropped
 * malformed items never shift the window into duplicates/skips, and stops once
 * it would exceed the offset cap so it can never loop on a clamped offset.
 */
function toOffsetPage(
  profiles: RankedProfile[],
  rawCount: number,
  limit: number,
  offset: number,
): RecommendationsResult {
  const candidateNextOffset = offset + rawCount;
  const hasMore = rawCount >= limit && candidateNextOffset <= MAX_RECOMMENDATION_OFFSET;
  const nextOffset = hasMore ? candidateNextOffset : null;
  const nextCursor = nextOffset !== null ? encodeOffsetCursor({ offset: nextOffset }) : null;
  return { recommendations: profiles, nextCursor, nextOffset, hasMore };
}

/** Clamp a requested offset into the supported range (`[0, MAX]`). */
function clampOffset(offset?: number): number {
  if (typeof offset !== 'number' || !Number.isFinite(offset) || offset <= 0) {
    return 0;
  }
  return Math.min(Math.floor(offset), MAX_RECOMMENDATION_OFFSET);
}

/**
 * Whether a ranking failure is Oxy being slow or unreachable — the SDK's own
 * timeout, no answer at all (`status: 0`), or a 5xx — rather than a request Oxy
 * refused or a bug on this side. The ranking endpoint is a scorer that routinely
 * takes seconds, so the first kind is an expected degradation the route's 503
 * already absorbs; only the second needs someone to act.
 */
function isOxyUnavailable(error: unknown): boolean {
  const failure = error instanceof ForegroundRankingError ? error.failure : error;
  if (!isRecord(failure)) return false;
  const { status, timeout } = failure;
  return timeout === true || (typeof status === 'number' && (status === 0 || status >= 500));
}

/**
 * Build the per-viewer cache key. Includes the viewer (or `anon`), the limit,
 * the pagination offset, and the SORTED excludeTypes so two requests with the
 * same effective inputs share a cache entry while anon and authed NEVER collide
 * and different pages (offsets) NEVER overwrite each other.
 */
function buildCacheKey(
  viewerId: string | undefined,
  limit: number,
  offset: number,
  excludeTypes: string[],
): string {
  const viewerPart = viewerId ? `u:${viewerId}` : 'anon';
  const typesPart = excludeTypes.length > 0 ? [...excludeTypes].sort().join(',') : 'none';
  return `${CACHE_PREFIX}${viewerPart}:l:${limit}:o:${offset}:t:${typesPart}`;
}

/**
 * Apply Mention's current viewer exclusions to a recommendation page.
 *
 * Oxy receives the same exclusions during ranking, but this local guard is
 * still required for cached pages: a block/restrict/mute may have been created
 * after Redis stored the page. Keeping the pagination metadata intact lets the
 * client continue past a page whose entries were removed by a newer privacy
 * decision.
 */
function filterExcludedProfiles(
  result: RecommendationsResult,
  excludeIds: string[] | undefined,
): RecommendationsResult {
  if (!excludeIds || excludeIds.length === 0) {
    return result;
  }

  const excluded = new Set(excludeIds);
  const recommendations = result.recommendations.filter(
    (profile) => !excluded.has(String(profile.id)),
  );

  return recommendations.length === result.recommendations.length
    ? result
    : { ...result, recommendations };
}

/**
 * Group content-affinity candidates into a bounded set of boost tiers. Each tier
 * shares one Oxy `appBoost` weight, so higher-affinity authors land in a
 * stronger tier. Mention only emits a small, fixed integer weight range
 * (1..{@link MAX_BOOST_TIER_WEIGHT}); Oxy clamps it to the app's profile anyway,
 * but keeping it small here avoids ever asserting an outsized boost.
 */
const MAX_BOOST_TIER_WEIGHT = 3;

/**
 * Map ranked content candidates to the `boosts` wire shape. Splits candidates
 * into {@link MAX_BOOST_TIER_WEIGHT} weight tiers by relative affinity (the top
 * candidates get the highest tier) and emits one boost entry per non-empty tier.
 * Returns `[]` for an empty candidate list.
 */
export function buildBoostsFromCandidates(
  candidates: ContentCandidate[],
): RecommendationBoostInput[] {
  if (candidates.length === 0) return [];

  // Candidates arrive sorted by descending weight. The strongest weight defines
  // the top of the range; tier = ceil(rank within range) so the highest-affinity
  // authors get the strongest boost. Single-weight inputs collapse to one tier.
  const maxWeight = candidates[0]?.weight ?? 0;
  const minWeight = candidates[candidates.length - 1]?.weight ?? 0;
  const span = maxWeight - minWeight;

  const tiers = new Map<number, string[]>();
  for (const candidate of candidates) {
    if (!candidate.userId) continue;
    let tier: number;
    if (span <= 0) {
      tier = MAX_BOOST_TIER_WEIGHT;
    } else {
      const ratio = (candidate.weight - minWeight) / span; // 0..1
      tier = Math.max(1, Math.ceil(ratio * MAX_BOOST_TIER_WEIGHT));
    }
    const bucket = tiers.get(tier);
    if (bucket) bucket.push(candidate.userId);
    else tiers.set(tier, [candidate.userId]);
  }

  const boosts: RecommendationBoostInput[] = [];
  // Emit strongest tiers first for readability/determinism.
  for (const weight of [...tiers.keys()].sort((a, b) => b - a)) {
    const userIds = tiers.get(weight);
    if (userIds && userIds.length > 0) {
      boosts.push({ userIds, weight, reason: 'content-affinity' });
    }
  }
  return boosts;
}

export class RecommendationService {
  constructor(
    private readonly rankingClient: OxyRankingClient = oxyRankingClient,
    private readonly affinityService: ContentAffinityService = contentAffinityService,
  ) {}

  /**
   * Resolve the viewer's exclusion set: Oxy-owned blocks/restrictions,
   * Mention-local mutes, and self. Viewer calls require an authenticated Oxy
   * client and fail closed when that privacy context cannot be resolved.
   */
  async resolveExcludeIds(viewerId: string, oxyClient?: OxyClient): Promise<string[]> {
    const privacyState = await UserPrivacyManager.loadPrivacyState(viewerId, {
      oxyClient,
      includeRestricted: true,
    });
    return Array.from(new Set([viewerId, ...privacyState.excludedUserIds]));
  }

  /**
   * Read a cached page (the full {@link RecommendationsResult}, including its
   * pagination metadata). Returns null on miss, a shape mismatch, or any cache
   * error (graceful).
   */
  private async readCache(key: string): Promise<RecommendationsResult | null> {
    try {
      const client = getRedisClient();
      if (!client?.isReady) return null;
      const raw = await client.get(key);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed) && Array.isArray(parsed.recommendations)) {
        return parsed as unknown as RecommendationsResult;
      }
      return null;
    } catch (error) {
      logger.debug('[RecommendationService] cache read failed:', error);
      return null;
    }
  }

  /** Write a page to cache. Best-effort; never throws. */
  private async writeCache(key: string, value: RecommendationsResult): Promise<void> {
    try {
      const client = getRedisClient();
      if (!client?.isReady) return;
      await client.set(key, JSON.stringify(value), { EX: CACHE_TTL_SECONDS });
    } catch (error) {
      logger.debug('[RecommendationService] cache write failed:', error);
    }
  }

  /**
   * Compute viewer-scoped content-affinity `boosts` for the ranking call.
   * SOFT-FAIL: any error in candidate computation logs and yields `[]` so the
   * recommendation still returns (boosts are purely additive). Logged-out callers
   * have no content history, so this is a no-op for them.
   */
  private async resolveBoosts(
    viewerId: string | undefined,
    options: GetContentCandidatesOptions,
  ): Promise<RecommendationBoostInput[]> {
    if (!viewerId) return [];
    try {
      const candidates = await this.affinityService.getContentCandidates(viewerId, options);
      return buildBoostsFromCandidates(candidates);
    } catch (error) {
      logger.warn(
        '[RecommendationService] content-affinity boosts failed; proceeding with none',
        error,
      );
      return [];
    }
  }

  /**
   * Produce a ranked recommendation page for the viewer. A ranking failure logs
   * which foreground round trip failed and throws
   * {@link RecommendationsUnavailableError}; a privacy read that fails closed
   * throws its own error.
   */
  async getRecommendations(input: GetRecommendationsInput): Promise<RecommendationsResult> {
    const limit = resolvePageLimit(input.limit, RECOMMENDATION_LIMIT_BOUNDS);
    const offset = clampOffset(input.offset);
    const excludeTypes = input.excludeTypes ?? [];
    const viewerId = input.viewerId;
    const oxyClient = input.oxyClient;

    const cacheKey = buildCacheKey(viewerId, limit, offset, excludeTypes);

    // A per-viewer cache key is not sufficient privacy isolation: the viewer
    // can block/restrict/mute an account while an older page is still cached.
    // Resolve the CURRENT exclusions before any cache hit can be returned, and
    // fail closed if that authoritative privacy read fails.
    const [excludeIds, cached] = await Promise.all([
      viewerId
        ? this.resolveExcludeIds(viewerId, oxyClient)
        : Promise.resolve<string[] | undefined>(undefined),
      // Present authority is rechecked by Oxy for every personalized read.
      viewerId || input.topic ? Promise.resolve(null) : this.readCache(cacheKey),
    ]);
    if (cached) {
      return filterExcludedProfiles(cached, excludeIds);
    }

    // Both paths share the current request's authoritative privacy read.
    const options: GetContentCandidatesOptions = {
      oxyClient,
      privacy: viewerId && excludeIds ? { viewerId, excludedIds: excludeIds } : undefined,
    };
    // A topic press asks for that subject alone. Never fill gaps with global
    // suggestions. Keep the usual eligibility, privacy and account filters.
    const authors = input.topic
      ? await this.affinityService.getContentCandidates(viewerId ?? '', {
          ...options,
          topic: input.topic,
          requestLanguages: input.requestLanguages,
        })
      : undefined;
    if (authors?.length === 0) return toOffsetPage([], 0, limit, 0);
    const boosts = authors
      ? buildBoostsFromCandidates(authors)
      : await this.resolveBoosts(viewerId, options);

    try {
      const { profiles, rawCount } = await this.rankingClient.rank({
        clientId: getMentionOxyClientId(),
        viewerId,
        foregroundClient: input.foregroundRankingClient,
        limit: authors ? MAX_RECOMMENDATION_LIMIT : limit,
        offset: authors ? 0 : offset,
        excludeIds,
        excludeTypes,
        boosts: boosts.length > 0 ? boosts : undefined,
      });

      // Defend against an upstream ranking regression/race that returns an id
      // it was explicitly asked to exclude.
      const result = filterExcludedProfiles(
        authors && input.topic
          ? toOffsetPage(rankTopicProfiles(profiles, authors, input.topic, limit), 0, limit, 0)
          : toOffsetPage(profiles, rawCount, limit, offset),
        excludeIds,
      );
      if (!viewerId && !input.topic) await this.writeCache(cacheKey, result);
      return result;
    } catch (error) {
      this.logRankingFailure(error);
      throw new RecommendationsUnavailableError();
    }
  }

  /**
   * The newest people on Oxy, in sign-up order. The list is the same for every
   * viewer, so one cached page serves everyone; the viewer's CURRENT exclusions
   * are applied on top of it, cached or not.
   */
  async getNewest(input: GetRecommendationsInput): Promise<RecommendationsResult> {
    const limit = resolvePageLimit(input.limit, RECOMMENDATION_LIMIT_BOUNDS);
    const offset = clampOffset(input.offset);
    const cacheKey = `${NEWEST_CACHE_PREFIX}l:${limit}:o:${offset}`;

    const [excludeIds, cached] = await Promise.all([
      input.viewerId
        ? this.resolveExcludeIds(input.viewerId, input.oxyClient)
        : Promise.resolve<string[] | undefined>(undefined),
      this.readCache(cacheKey),
    ]);
    if (cached) return filterExcludedProfiles(cached, excludeIds);

    let page: RecommendationsResult;
    try {
      const { profiles, rawCount } = await this.rankingClient.newest({ limit, offset });
      page = toOffsetPage(profiles, rawCount, limit, offset);
    } catch (error) {
      this.logRankingFailure(error);
      throw new RecommendationsUnavailableError();
    }
    await this.writeCache(cacheKey, page);
    return filterExcludedProfiles(page, excludeIds);
  }

  /**
   * Oxy timing out or answering 5xx is a warning (the 503 is the designed
   * degradation); anything else is an error.
   */
  private logRankingFailure(error: unknown): void {
    const context = {
      reason: error instanceof Error ? error.message : 'unknown',
      ...(error instanceof ForegroundRankingError ? error.failure : {}),
    };
    if (isOxyUnavailable(error)) {
      logger.warn('[RecommendationService] ranking failed', context);
    } else {
      logger.error('[RecommendationService] ranking failed', context);
    }
  }
}

export const recommendationService = new RecommendationService();
export default recommendationService;
