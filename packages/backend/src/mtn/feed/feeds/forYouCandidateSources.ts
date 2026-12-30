import {
  expandSubjects,
  withParentTopics,
} from '../../../services/moderation/contentClassification/topicHierarchy';
import { eligibleActivitySubscriptionAuthors } from '../../../services/notifications/activitySubscriptionInterest';
/**
 * For You — multi-source candidate generation.
 *
 * The authenticated For You feed used to rank only the global NEWEST public
 * posts, so ranking never even SAW relevant posts from followed / affinity /
 * preferred-topic authors unless they happened to fall inside the global-recency
 * window. On a noisy federated instance that pool is mostly irrelevant.
 *
 * This module replaces that single query with a UNION of bounded, parallel
 * candidate sub-queries — each consuming a different personalization signal —
 * and returns the merged, de-duplicated pool. The caller feeds that pool into
 * the EXISTING rank → dedup → never-blank → diversify → page → cursor pipeline
 * unchanged.
 *
 * Sources:
 *   1. FOLLOWING  — posts from authors the viewer actually follows (incl. federated).
 *   2. AFFINITY   — posts from authors the viewer engages with
 *      (`userBehavior.preferredAuthors` ∪ `ContentAffinityService`).
 *   3. TOPICS     — DISCOVERY: posts whose classification topics match the
 *      viewer's preferred topics.
 *   4. REGION     — DISCOVERY: posts in the viewer's region.
 *   5. TRENDING   — DISCOVERY: recent high-engagement posts.
 *   6. GLOBAL     — DISCOVERY: recent public posts (the old behavior), SMALL cap,
 *      for serendipity.
 *
 * There is no LANGUAGE lane. There used to be, and it was the wrong shape twice
 * over: it ADDED in-language candidates rather than excluding off-language ones,
 * so it could not stop the other four discovery lanes from filling the pool with
 * posts the reader cannot read; and it keyed off the LEARNED
 * `userBehavior.preferredLanguages`, an append-on-any-interaction array that a
 * skipped post wrote to — so scrolling past German taught the lane to fetch more
 * German. Language is now a PREDICATE on every discovery lane
 * ({@link withDiscoveryGuards}), keyed off the reader's declared languages.
 *
 * ROOTS: every lane draws from {@link buildBaseMatch}, which admits thread ROOTS
 * only — see its doc for why that constraint belongs there and nowhere else.
 *
 * SAFETY: For You is the curated algorithmic feed and must be uniformly SFW.
 * The DISCOVERY sources (topics, region, trending, global) EXCLUDE
 * sensitive / NSFW content at the query level, and a single sensitive/NSFW guard
 * is additionally applied to the MERGED pool (post-union, pre-rank) so EVERY
 * source — including FOLLOWING and AFFINITY — is covered. The separate
 * chronological Following feed is unaffected; only For You is filtered here.
 *
 * Each source is recency-windowed, per-source capped, and selects only the
 * candidate column set. The merged pool is additionally bounded by
 * `MtnConfig.feed.candidateSources.maxPool`. All caps/windows live in
 * `shared-types` config — no magic numbers here.
 *
 * The per-lane gather functions are EXPORTED so the composable feed-engine
 * source modules (`engine/sources/forYouSources.ts`) can wrap the EXACT same
 * queries.
 */

import { MtnConfig, PostVisibility } from '@mention/shared-types';
import {
  and,
  arrayOverlaps,
  desc,
  eq,
  gt,
  getTableColumns,
  sql,
  gte,
  inArray,
  lte,
  or,
  type SQL,
} from 'drizzle-orm';
import { unionAll } from 'drizzle-orm/pg-core';
import { getDb } from '../../../db/postgres';
import {
  engagementRankSql,
  postClassificationTopicRefs,
  posts,
  postAuthorships,
  postSubscriptions,
} from '../../../db/schema';
import { assembleShellRecords } from '../../../db/posts/postRepository';
import { ContentAffinityService } from '../../../services/feed/ContentAffinityService';
import { normalizeTopicAffinityName } from '../../../services/feed/ranking/signalContext';
import { topicName } from '../../../services/topics/topicNames';
import { withoutExcludedTopicPreferences } from '../../../services/topics/excludedUserTopics';
import { isTopicSlug } from '../../../services/moderation/contentClassification/taxonomy';
import { localizedSubjectPosts } from '../localizedSubjectPosts';
import { sensitiveExcludeSql, isSensitivePost } from '../feedSafety';
import {
  audienceWithoutLanguageFilterSql,
  discoveryLanguageSql,
  viewerLanguageFilter,
} from '../feedLanguage';
import { isAffinityRelationship } from '../recommendation/viewerChoice';
import { wantsPolitics } from '../recommendation/interests';
import { topicCandidateIds } from './topicCandidateWindow';
import { logger } from '../../../utils/logger';
import { localizedEngagement } from './localizedEngagement';
import { followedAuthorsSql } from '../../../utils/postAuthorship';
import {
  followedCommunitiesSql,
  excludeSeenSql,
  notARepostSql,
  notCollapsedCrosspostSql,
} from '../../../utils/feedQueryBuilder';
import {
  type EngagementRankWindow,
  selectRecentEngagedRoots,
  selectPostsByEngagementRank,
} from '../../../db/posts/engagementRankScan';
import { chronoCursorSql, chronoOrderBy } from '../CursorBuilder';
import type { CandidatePost as EngineCandidatePost } from '../engine/types';
import type { OxyClient } from '../../../utils/privacyHelpers';

/** Minimal viewer-behavior shape this module reads. */
export interface CandidateUserBehavior {
  hiddenAuthors?: string[];
  mutedAuthors?: string[];
  blockedAuthors?: string[];
  preferredAuthors?: Array<{ authorId?: string; weight?: number }>;
  preferredTopics?: Array<{ topic?: string; topicId?: unknown; weight?: number }>;
}

/** Inputs to candidate gathering, resolved by the caller. */
export interface GatherForYouCandidatesParams {
  candidateLimit?: number;
  rankingAsOf?: number;
  viewerId: string;
  /** Author ids the viewer actually follows (including accepted federated follows). */
  followingIds: string[];
  activitySubscribedAuthorIds?: string[];
  /** Author ids from subscribed lists; feed-inclusion only, never follow authorization. */
  subscribedListMemberIds?: string[];
  /** The followed accounts that are communities (see `FeedContext.followedCommunityIds`). */
  followedCommunityIds?: string[];
  /** Viewer behavior document, or undefined when the viewer has none yet. */
  userBehavior?: CandidateUserBehavior;
  selectedTopics?: readonly string[];
  /**
   * The viewer's DOMINANT learned coarse region, resolved by the controller.
   * Drives the REGION discovery source. Best-effort and usually `undefined`
   * (post region is sparse) → the region source is skipped entirely, never an
   * error.
   */
  viewerRegion?: string;
  /**
   * The viewer's languages as ISO 639-1 BASE subtags, resolved once by
   * `loadViewerFeedContext` (Oxy account, else the request). Applied as a HARD
   * SQL predicate to every lane used as a RECOMMENDATION in For You. Trust may
   * exempt an author from the discovery-quality gate, never from readability.
   * Empty ⇒ no lane is filtered because the reader's languages are unknown.
   */
  viewerLanguages?: string[];
  /** Post ids already seen this session — excluded from every source. */
  seenPostIds: string[];
  /** Authenticated request-scoped Oxy client for affinity privacy/ACL reads. */
  oxyClient?: OxyClient;
  /** Injectable for testing; defaults to the shared singleton. */
  contentAffinityService?: Pick<ContentAffinityService, 'getContentCandidates'>;
}

// Public discovery also powers anonymous home and public custom feeds. Keep
// its inputs independent of viewer identity and relationship data.
export type PublicDiscoveryParams = Pick<
  GatherForYouCandidatesParams,
  'candidateLimit' | 'rankingAsOf' | 'viewerLanguages' | 'seenPostIds'
> & {
  chronologicalCursor?: string;
  /** The signed-in reader: always shown their own targeted posts. */
  viewerId?: string;
};

/** Candidate post — same shape the feed engine sources return. */
export type CandidatePost = EngineCandidatePost;

const sharedContentAffinityService = new ContentAffinityService();

/**
 * Base predicate shared by every source: public, published, a thread ROOT rather
 * than a reply, NOT a boost (boosts are an intentionally-empty mirror shape; they
 * are surfaced via the original), not already seen, and within the recency window.
 *
 * THE ROOT CONSTRAINT LIVES HERE, not in the individual lanes. For You is the
 * curated algorithmic feed, and a reply read outside its thread is close to
 * meaningless — "thank you!", "same", "@someone yes" — so the pool it ranks over
 * must be thread roots. Stating that once, in the definition all eight lanes
 * already funnel through, is what makes the rule true of the whole feed: it was
 * previously applied by ONE lane (trending) and the other six inherited nothing,
 * so a reply excluded from trending re-entered through following, topics,
 * region, affinity, subscribed lists or global. Measured against
 * production on 2026-08-01, replies were 9,330 of the 19,798 public published
 * posts in the 7-day window — 47.1% of the universe the pool is drawn from.
 *
 * The stored `is_reply` column is the shared definition rather than a local
 * `parent_post_id is null`: a federated reply whose parent never resolved carries
 * only `federation_in_reply_to`, and reading the local link alone would let
 * exactly those back in — which is why `derivesReplyIntent` ORs the two encodings
 * once, at write time, into the one column every reader tests.
 *
 * This does NOT touch the chronological Following / List / Topic timelines
 * (`engine/sources/forYouSources.ts`), which build their own matches — seeing
 * replies from accounts you deliberately follow is the conventional behaviour and
 * is deliberately kept. Self-threads also survive: `ThreadSlicingService` pulls a
 * root's children with its OWN query, so the root entering this pool is enough to
 * render the whole chain.
 */
function buildBaseConditions(seenPostIds: string[], since: Date, asOf?: number): SQL[] {
  const conditions = [
    ...buildBaseConditionsOutsideScan(seenPostIds),
    eq(posts.isReply, false),
    gte(posts.createdAt, since),
  ];
  if (asOf !== undefined) conditions.push(lte(posts.createdAt, new Date(asOf)));
  return conditions;
}

/**
 * {@link buildBaseConditions} without roots-only and the `created_at` window,
 * for the lane that hands those to `selectPostsByEngagementRank` as options
 * (trending), so the scan can apply them inside its index.
 */
function buildBaseConditionsOutsideScan(seenPostIds: string[]): SQL[] {
  const conditions: SQL[] = [
    eq(posts.visibility, PostVisibility.PUBLIC),
    eq(posts.status, 'published'),
    notCollapsedCrosspostSql(),
    notARepostSql(),
  ];
  const seen = excludeSeenSql(seenPostIds);
  if (seen) conditions.push(seen);
  return conditions;
}

/** The `created_at` window {@link buildBaseConditions} applies. */
function baseWindow(since: Date, asOf?: number): EngagementRankWindow {
  return { since, until: asOf === undefined ? undefined : new Date(asOf) };
}

/**
 * Add every DISCOVERY-only guard: the sensitive filter, and the reader-language
 * predicate.
 *
 * Both live HERE, on the one wrapper all five discovery lanes already funnel
 * through, rather than in each lane — because a guard stated per-lane is a guard
 * a new lane inherits nothing of. That is not hypothetical: it is exactly how the
 * root-only rule came to be applied by trending alone while seven other lanes let
 * replies back in (see {@link buildBaseConditions}), and how `popularSource` ended
 * up the one discovery surface with no language predicate at all.
 *
 * Trusted lanes use the language-only wrapper below: author trust and reader
 * readability are independent decisions.
 *
 * NSFW-hashtag exclusion is deliberately NOT applied here: it is applied to the
 * merged pool in code via the shared {@link isSensitivePost} predicate, which
 * covers every source uniformly (including following and affinity, which have no
 * query-level safety filter at all) and operates on an already-bounded pool.
 */
function withDiscoveryGuards(conditions: SQL[], params: PublicDiscoveryParams): SQL[] {
  return withViewerLanguage([...conditions, sensitiveExcludeSql()], params);
}

/**
 * Add ONLY the reader-language predicate.
 *
 * Separate from {@link withDiscoveryGuards} because "is this author's quality
 * vouched for?" and "can the reader read this?" are different questions, and one
 * lane answers them differently: AFFINITY.
 *
 * Affinity is not a lane the reader chose. `resolveAffinityAuthorIds` builds it
 * from `userBehavior.preferredAuthors` and `ContentAffinityService`, and it
 * EXPLICITLY EXCLUDES everyone the viewer follows — so by construction it is
 * "people you do not follow". It is `trusted` for the discovery GATE, which is
 * right: these authors were vouched for by the reader's own engagement, so their
 * quality is not in question. It is NOT trusted for LANGUAGE, which was the bug:
 * engagement vouches for an author, it does not teach the reader a language.
 *
 * The loop that made it visible: resting on a post for the 2 seconds
 * `FeedInteractionTracker` counts as a view used to add its author to
 * `preferredAuthors` (at weight 0), and this lane took every entry. One
 * off-language post that leaked in from anywhere therefore bought its author a
 * PERMANENT exemption from the filter. A view no longer makes an author an
 * affinity, but topic and hashtag affinity still admit people the viewer never
 * chose, so the predicate stays.
 */
function withViewerLanguage(
  conditions: SQL[],
  params: Pick<PublicDiscoveryParams, 'viewerLanguages' | 'viewerId'>,
): SQL[] {
  // `discoveryLanguageSql`, so an audience applies even with the switch off.
  const language = discoveryLanguageSql({
    viewerBaseLanguages: params.viewerLanguages,
    currentUserId: params.viewerId,
  });
  return language ? [...conditions, language] : conditions;
}

/**
 * Mark a batch of shell records (flat columns only — see `assembleShellRecords`)
 * as `_unassembled`, so `PostHydrationService.hydrateSlices` knows to resolve
 * the full 9-table join later, ONLY for whichever of these survive to the
 * final page. Ranking, dedup and slicing all read flat columns only and never
 * throw on the empty `authorship`/`mentions`/`content` media/variants a shell
 * carries — see `assembleShellRecords`'s doc comment for the one exception
 * that matters (mediaBoost/portraitBoost score a shell neutrally).
 */
function toUnassembledCandidates(rows: readonly (typeof posts.$inferSelect)[]): CandidatePost[] {
  return assembleShellRecords(rows).map((record) => ({ ...record, _unassembled: true }));
}

/** Run a bounded source query; soft-fail to `[]` so one bad source never sinks the feed. */
async function runSource(
  label: string,
  conditions: SQL[],
  cap: number,
  failOnError = false,
  orderBy: SQL[] = chronoOrderBy(),
): Promise<CandidatePost[]> {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(posts)
      .where(and(...conditions))
      // `created_at` leads by default; the id is the uniqueness tiebreak that
      // makes the order total. See `chronoOrderBy` in `CursorBuilder.ts`.
      .orderBy(...orderBy)
      .limit(cap);
    // Shell-only: the 9-table join is deferred until the engine knows which
    // ~20-40 candidates, of the up to 7 lanes' worth gathered here, actually
    // make the final page — see `toUnassembledCandidates`.
    return toUnassembledCandidates(rows);
  } catch (error) {
    if (failOnError) throw error;
    logger.warn(`[ForYouCandidates] source "${label}" failed; skipping`, error);
    return [];
  }
}

/**
 * Evaluate the eligibility predicate once. Both top-N sorts read the same
 * narrow PostgreSQL CTE (id, time, score). Fetch each selected shell once,
 * even when a popular post is also recent. The whole selection sees a single
 * snapshot. Keep the recent tail to refill overlaps between the two slices.
 * Only pass bounded predicates. A topic alone can match millions of posts.
 */
async function blendedSource(
  lane: 'affinity' | 'topics',
  conditions: SQL[],
  cap: number,
  failOnError: boolean,
): Promise<CandidatePost[]> {
  if (cap < 4) return runSource(lane, conditions, cap, failOnError);
  const recentFirst = lane === 'affinity' ? Math.ceil(cap / 2) : 0;
  const engagedCap = lane === 'affinity' ? cap - recentFirst : Math.ceil(cap / 2);
  try {
    const db = getDb();
    const eligible = db.$with(lane === 'affinity' ? 'eligible_affinity' : 'eligible_topics').as(
      db
        .select({
          id: posts.id,
          createdAt: posts.createdAt,
          score: engagementRankSql(posts).as('engagement_score'),
        })
        .from(posts)
        .where(and(...conditions)),
    );
    const chronological = [sql`${eligible.createdAt} desc nulls last`, desc(eligible.id)];
    const ids = unionAll(
      db
        .select({ id: eligible.id })
        .from(eligible)
        .orderBy(...chronological)
        .limit(cap),
      db
        .select({ id: eligible.id })
        .from(eligible)
        .orderBy(desc(eligible.score), ...chronological)
        .limit(engagedCap),
    );
    const rows = await db
      .with(eligible)
      .select({ ...getTableColumns(posts), score: engagementRankSql(posts) })
      .from(posts)
      .where(inArray(posts.id, ids))
      .orderBy(...chronoOrderBy());
    // Stable sort preserves the database's timestamp/id tie break. Restore
    // the original lane priorities before filling the rest chronologically.
    const popular = rows
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, engagedCap);
    const union = [...new Set([...rows.slice(0, recentFirst), ...popular, ...rows])];
    const selected = lane === 'topics' ? topicCandidates(union, cap) : union.slice(0, cap);
    return toUnassembledCandidates(selected.map(({ score: _score, ...post }) => post));
  } catch (error) {
    logger.warn('[ForYouCandidates] Combined selection failed, trying recent posts', {
      error,
    });
    return runSource(lane, conditions, cap, failOnError);
  }
}

/**
 * Resolve the AFFINITY author-id set: top `preferredAuthors` (by weight, and only
 * those above the relationship floor — see {@link isAffinityRelationship}) unioned
 * with `ContentAffinityService` candidates, de-duplicated, with the viewer and
 * already-followed authors removed (FOLLOWING covers those), clamped to the
 * `maxAuthorIds` cap. Soft-fails the affinity-service call to an empty set.
 */
async function resolveAffinityAuthorIds(params: GatherForYouCandidatesParams): Promise<string[]> {
  const cfg = MtnConfig.feed.candidateSources;
  const followingSet = new Set(params.followingIds);
  const ids = new Set<string>();

  const preferred = (params.userBehavior?.preferredAuthors ?? [])
    .filter(
      (a): a is { authorId: string; weight?: number } =>
        typeof a.authorId === 'string' && a.authorId.length > 0 && isAffinityRelationship(a),
    )
    .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
    .slice(0, cfg.maxPreferredAuthors);
  for (const a of preferred) {
    if (a.authorId !== params.viewerId && !followingSet.has(a.authorId)) ids.add(a.authorId);
  }

  try {
    const service = params.contentAffinityService ?? sharedContentAffinityService;
    const affinity = await service.getContentCandidates(params.viewerId, {
      limit: cfg.maxAffinityCandidates,
      oxyClient: params.oxyClient,
    });
    for (const c of affinity) {
      if (c.userId && c.userId !== params.viewerId && !followingSet.has(c.userId)) {
        ids.add(c.userId);
      }
    }
  } catch (error) {
    logger.warn(
      '[ForYouCandidates] affinity-service candidates failed; using preferredAuthors only',
      error,
    );
  }

  return Array.from(ids).slice(0, cfg.maxAuthorIds);
}

/**
 * The recency-window start used by every For You lane. Computed inside the call
 * (never at module scope) so the window tracks request time.
 */
function recencyStart(asOf = Date.now()): Date {
  return new Date(asOf - MtnConfig.feed.candidateSources.recencyWindowMs);
}

/** Followed author ids, clamped to the id-set cap. */
function resolveFollowingIds(params: GatherForYouCandidatesParams): string[] {
  return params.followingIds.slice(0, MtnConfig.feed.candidateSources.maxAuthorIds);
}

/** Subscribed-list author ids minus the viewer + already-followed, clamped. */
function resolveSubscribedListIds(params: GatherForYouCandidatesParams): string[] {
  const followSet = new Set([params.viewerId, ...params.followingIds]);
  return Array.from(new Set(params.subscribedListMemberIds ?? []))
    .filter((id) => id !== params.viewerId && !followSet.has(id))
    .slice(0, MtnConfig.feed.candidateSources.maxAuthorIds);
}

/** Preferred topic slugs and registry ids (by descending weight), clamped. */
function resolvePreferredTopicKeys(params: GatherForYouCandidatesParams): {
  names: string[];
  ids: string[];
} {
  const selected = params.selectedTopics ?? [];
  const skipPolitical = selected.length > 0 && !wantsPolitics(selected);
  const entries = withoutExcludedTopicPreferences(params.userBehavior?.preferredTopics ?? [])
    .filter(
      (t): t is { topic: string; topicId?: unknown; weight?: number } =>
        typeof t.topic === 'string' &&
        t.topic.length > 0 &&
        (!skipPolitical || !wantsPolitics([t.topic])),
    )
    .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
    .slice(0, MtnConfig.feed.candidateSources.maxPreferredTopics);
  const names = [
    ...new Set(
      [...(params.selectedTopics ?? []), ...entries.map((t) => t.topic)]
        .map((raw) => {
          const slug = topicName(raw);
          return isTopicSlug(slug) ? slug : normalizeTopicAffinityName(raw);
        })
        .filter(Boolean),
    ),
  ].slice(0, MtnConfig.feed.candidateSources.maxPreferredTopics);
  const ids = [
    ...new Set(
      entries.map((t) => (t.topicId ? String(t.topicId) : '')).filter((id) => id.length > 0),
    ),
  ];
  return { names: expandSubjects(names), ids };
}

/** The non-empty coarse region string, or undefined. */
function resolveRegion(params: GatherForYouCandidatesParams): string | undefined {
  return typeof params.viewerRegion === 'string' && params.viewerRegion.length > 0
    ? params.viewerRegion
    : undefined;
}

// --- Individual candidate lanes (each self-contained; wrapped by engine sources). ---

/** Bell interest adds supply even when the author is outside follows/affinity. */
export async function gatherActivitySubscriptionsLane(
  params: GatherForYouCandidatesParams,
): Promise<CandidatePost[]> {
  const eligibleIds = eligibleActivitySubscriptionAuthors(
    params.activitySubscribedAuthorIds,
    params.userBehavior,
  );
  if (!eligibleIds.length) return [];
  const since = recencyStart(params.rankingAsOf);
  // The viewer-keyed semijoin is additionally restricted to eligible bell authors;
  // persisted edges must not reintroduce a hidden/muted/blocked bell.
  const matchedPosts = getDb()
    .select({ id: postAuthorships.postId })
    .from(postSubscriptions)
    .innerJoin(postAuthorships, eq(postAuthorships.oxyUserId, postSubscriptions.authorId))
    .where(
      and(
        eq(postSubscriptions.subscriberId, params.viewerId),
        inArray(postSubscriptions.authorId, eligibleIds),
        eq(postAuthorships.status, 'accepted'),
        gte(postAuthorships.postCreatedAt, since),
      ),
    );
  const candidates = await runSource(
    'activity-subscriptions',
    withViewerLanguage(
      [
        ...buildBaseConditions(params.seenPostIds, since, params.rankingAsOf),
        inArray(posts.id, matchedPosts),
      ],
      params,
    ),
    params.candidateLimit ?? MtnConfig.feed.candidateSources.perSource.following,
    params.candidateLimit !== undefined,
  );
  return candidates.map((post) => ({ ...post, activitySubscriptionMatch: true }));
}

/** FOLLOWING: posts from followed authors (sensitive allowed at query level). */
export async function gatherFollowingLane(
  params: GatherForYouCandidatesParams,
): Promise<CandidatePost[]> {
  const followingIds = resolveFollowingIds(params);
  // The window rides on the authorship index too, not only on `posts` — see
  // `followedAuthorsSql`: 9,712 buffers against 1,227 for 300 followed authors.
  const since = recencyStart(params.rankingAsOf);
  // A followed community's posts are written by its members: reached by
  // `community_oxy_user_id`, and only when the viewer follows one, so everyone
  // else reads the plain author clause.
  const communityIds = (params.followedCommunityIds ?? []).slice(
    0,
    MtnConfig.feed.candidateSources.maxAuthorIds,
  );
  if (followingIds.length === 0 && communityIds.length === 0) return [];
  const followed =
    communityIds.length > 0
      ? (or(
          followedAuthorsSql(followingIds, since),
          followedCommunitiesSql(communityIds, since),
        ) as SQL)
      : followedAuthorsSql(followingIds, since);
  return runSource(
    'following',
    withViewerLanguage(
      [
        ...buildBaseConditions(
          params.seenPostIds,
          since,
          params.candidateLimit === undefined ? undefined : params.rankingAsOf,
        ),
        followed,
      ],
      params,
    ),
    params.candidateLimit ?? MtnConfig.feed.candidateSources.perSource.following,
    params.candidateLimit !== undefined,
  );
}

/** SUBSCRIBED LISTS: public posts from list authors only (feed-inclusion, not follow). */
export async function gatherSubscribedListsLane(
  params: GatherForYouCandidatesParams,
): Promise<CandidatePost[]> {
  const subscribedListMemberIds = resolveSubscribedListIds(params);
  if (subscribedListMemberIds.length === 0) return [];
  const since = recencyStart(params.rankingAsOf);
  return runSource(
    'subscribed-lists',
    withViewerLanguage(
      [
        ...buildBaseConditions(
          params.seenPostIds,
          since,
          params.candidateLimit === undefined ? undefined : params.rankingAsOf,
        ),
        followedAuthorsSql(subscribedListMemberIds, since),
      ],
      params,
    ),
    params.candidateLimit ?? MtnConfig.feed.candidateSources.perSource.following,
    params.candidateLimit !== undefined,
  );
}

/**
 * AFFINITY: posts from affinity authors (sensitive allowed at query level).
 *
 * Language-filtered, unlike the other two lanes the engine marks `trusted` — see
 * {@link withViewerLanguage} for why.
 */
export async function gatherAffinityLane(
  params: GatherForYouCandidatesParams,
): Promise<CandidatePost[]> {
  const affinityAuthorIds = await resolveAffinityAuthorIds(params);
  if (affinityAuthorIds.length === 0) return [];
  const since = recencyStart(params.rankingAsOf);
  const cap = params.candidateLimit ?? MtnConfig.feed.candidateSources.perSource.affinity;
  const failOnError = params.candidateLimit !== undefined;
  const conditions = withViewerLanguage(
    [
      ...buildBaseConditions(
        params.seenPostIds,
        since,
        params.candidateLimit === undefined ? undefined : params.rankingAsOf,
      ),
      followedAuthorsSql(affinityAuthorIds, since),
    ],
    params,
  );
  return blendedSource('affinity', conditions, cap, failOnError);
}

// The lane is a bounded set of candidates, before the final ranking.
// Keep the best match from each author, then fill in original order.
// A repeat remains eligible on the next scan through seenPostIds.
function topicCandidates<T extends { oxyUserId?: string | null }>(pool: T[], cap: number) {
  if (pool.length <= cap) return pool;
  const seen = new Set<string>();
  const first: T[] = [];
  const repeats: T[] = [];
  for (const post of pool) {
    const author = post.oxyUserId;
    if (author && !seen.has(author)) {
      seen.add(author);
      first.push(post);
      if (first.length === cap) return first;
    } else repeats.push(post);
  }
  return [...first, ...repeats.slice(0, cap - first.length)];
}

/**
 * TOPICS (DISCOVERY): classification-topic match, sensitive excluded (SFW).
 *
 * Matches both `posts.classification_topics` and canonical
 * `post_classification_topic_refs`, blending recent posts with top-engagement
 * topic matches inside the recency window so active topics don't drown in
 * zero-engagement noise.
 */
export async function gatherTopicsLane(
  params: GatherForYouCandidatesParams,
): Promise<CandidatePost[]> {
  const { names, ids } = resolvePreferredTopicKeys(params);
  if (names.length === 0 && ids.length === 0) return [];
  const db = getDb();
  // A scalar lookup by (post_id, name) prevents a hashed EXISTS subplan
  // from reading an entire popular topic's history before the first result.
  const refs = postClassificationTopicRefs;
  const refMatch = sql`(select true from ${refs} where ${refs.postId} = ${posts.id} and ${or(
    names.length ? inArray(refs.name, names) : undefined,
    ids.length ? inArray(refs.topicId, ids) : undefined,
  )} limit 1)`;
  const topicMatch =
    names.length > 0 ? or(arrayOverlaps(posts.classificationTopics, names), refMatch) : refMatch;
  const cap = params.candidateLimit ?? MtnConfig.feed.candidateSources.perSource.topics;
  const failOnError = params.candidateLimit !== undefined;
  const conditions = withDiscoveryGuards(
    buildBaseConditions(
      params.seenPostIds,
      recencyStart(params.rankingAsOf),
      params.candidateLimit === undefined ? undefined : params.rankingAsOf,
    ),
    params,
  );
  // Keep the new end live between seed refreshes. Use the root chronology
  // index for this window; applying topics or languages here defeats the bound.
  const recent = db
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        eq(posts.isReply, false),
        eq(posts.visibility, 'public'),
        eq(posts.status, 'published'),
        gte(posts.createdAt, recencyStart(params.rankingAsOf)),
        params.rankingAsOf === undefined
          ? undefined
          : lte(posts.createdAt, new Date(params.rankingAsOf)),
        excludeSeenSql(params.seenPostIds),
      ),
    )
    .orderBy(...chronoOrderBy())
    .limit(Math.max(256, cap));
  const seeds = await topicCandidateIds(
    names,
    ids,
    params.seenPostIds,
    cap,
    viewerLanguageFilter(params.viewerLanguages),
  );
  const window = sql`${posts.id} = any(array(${recent}) || ${sql.param(seeds)}::text[])`;
  const exact = await blendedSource(
    'topics',
    [window, topicMatch as SQL, ...conditions],
    cap,
    failOnError,
  );
  const languages = viewerLanguageFilter(params.viewerLanguages);
  const subjects = [
    ...new Set((params.selectedTopics ?? []).map(topicName).filter(isTopicSlug)),
  ].slice(0, MtnConfig.feed.candidateSources.maxPreferredTopics);
  if (!languages?.length || !subjects.length || cap < 1) return exact;

  // Twelve hits from one publisher or one learned topic do not cover
  // the reader's choices. Look for missing subjects first, using a single
  // shared language window even when several subjects are absent.
  const authors = new Set(exact.map((post) => post.oxyUserId).filter(Boolean));
  const covered = new Set(
    withParentTopics(
      exact.flatMap((post) => (post.postClassification?.topics ?? []).map(topicName)),
    ),
  );
  const missing = subjects.filter((name) => !covered.has(name));
  const short = exact.length < Math.min(cap, 12);
  const sparse = short || authors.size < Math.min(4, cap);
  if (!sparse && !missing.length) return exact;
  const recovered = await localizedSubjectPosts({
    languages,
    subjects: sparse ? [...missing, ...subjects.filter((name) => covered.has(name))] : missing,
    conditions,
    exclude: new Set([...params.seenPostIds, ...exact.map((row) => row.id)]),
    // When the indexed pool is sufficient, use warm hints without waiting
    // for a cold language scan. Limit replacements to a third of the lane.
    use: short ? 'fill' : 'diversify',
    cap: Math.min(sparse ? 12 : missing.length, Math.max(cap - exact.length, Math.floor(cap / 3))),
  });
  if (!recovered.length) return exact;
  const extra = toUnassembledCandidates(recovered);
  // A full, already diverse pool may still lack an explicitly chosen
  // subject. Reserve room for its best match without displacing the head.
  if (!sparse && exact.length + extra.length > cap) {
    return [...exact.slice(0, cap - extra.length), ...extra];
  }
  return topicCandidates([...exact, ...extra], cap);
}

/** REGION (DISCOVERY): region match, sensitive excluded (SFW). */
export async function gatherRegionLane(
  params: GatherForYouCandidatesParams,
): Promise<CandidatePost[]> {
  const region = resolveRegion(params);
  if (!region) return [];
  return runSource(
    'region',
    withDiscoveryGuards(
      [
        ...buildBaseConditions(
          params.seenPostIds,
          recencyStart(params.rankingAsOf),
          params.candidateLimit === undefined ? undefined : params.rankingAsOf,
        ),
        eq(posts.classificationRegion, region),
      ],
      params,
    ),
    params.candidateLimit ?? MtnConfig.feed.candidateSources.perSource.region,
    params.candidateLimit !== undefined,
  );
}

/**
 * TRENDING (DISCOVERY): recent high-engagement, sensitive excluded. Sorted by
 * the shared engagement composite so the pool surfaces resonating content; final
 * ranking still re-scores everything.
 *
 * Uses `engagementRankSql` — the SAME composite the discovery lanes use, in
 * which the federated boost subset is dampened, so a burst of remote Announces
 * no longer fakes a trending post.
 */
export async function gatherTrendingLane(params: PublicDiscoveryParams): Promise<CandidatePost[]> {
  const cfg = MtnConfig.feed.candidateSources;
  try {
    // The roots-only rule is in `buildBaseConditions` now, so this lane no longer
    // states it — it was the only lane that ever did, which is exactly the bug.
    // `withDiscoveryGuards` split in two: the sensitive filter stays a
    // predicate, the reader's languages go to the scan as an option.
    const languages = viewerLanguageFilter(params.viewerLanguages);
    const limit = params.candidateLimit ?? cfg.perSource.trending;
    const scan = {
      lane: 'trending' as const,
      where: and(
        ...buildBaseConditionsOutsideScan(params.seenPostIds),
        await chronoCursorSql(params.chronologicalCursor),
        sensitiveExcludeSql(),
        // The scan states the audience with its `languages`; without them, here.
        audienceWithoutLanguageFilterSql({
          viewerBaseLanguages: params.viewerLanguages,
          currentUserId: params.viewerId,
        }),
      ) as SQL,
      window: baseWindow(
        recencyStart(params.rankingAsOf),
        params.candidateLimit === undefined ? undefined : params.rankingAsOf,
      ),
      isReply: false,
      languages,
      tiebreak: 'createdAt' as const,
      limit,
    };
    const rows =
      languages && params.candidateLimit !== undefined && !params.chronologicalCursor
        ? await localizedEngagement({ ...scan, languages })
        : await selectPostsByEngagementRank({
            ...scan,
            readSingle: !languages,
            costKey: languages ? JSON.stringify(['trending', limit, ...languages]) : undefined,
          });
    // The scan stamps the composite it sorted on; this lane's candidates never
    // carried it, and the shell is built from the `posts` columns alone.
    return toUnassembledCandidates(rows.map(({ engagementScore: _score, ...row }) => row));
  } catch (error) {
    if (params.candidateLimit !== undefined) throw error;
    logger.warn('[ForYouCandidates] source "trending" failed; skipping', error);
    return [];
  }
}

/** GLOBAL (DISCOVERY): recent public, small cap, sensitive excluded (SFW). */
export async function gatherGlobalLane(
  params: PublicDiscoveryParams,
  engagedOnly = false,
): Promise<CandidatePost[]> {
  const since = recencyStart(params.rankingAsOf);
  const ceiling = params.candidateLimit === undefined ? undefined : params.rankingAsOf;
  const languages = engagedOnly && viewerLanguageFilter(params.viewerLanguages);
  if (
    languages &&
    ceiling !== undefined &&
    params.candidateLimit !== undefined &&
    !params.chronologicalCursor
  ) {
    // The rank table carries root, time, language and positive-score checks.
    // Keep every remaining guard inside the lateral lookup before LIMIT.
    const rows = await selectRecentEngagedRoots({
      where: and(
        ...buildBaseConditionsOutsideScan(params.seenPostIds),
        sensitiveExcludeSql(),
      ) as SQL,
      window: { since, until: new Date(ceiling) },
      languages,
      limit: params.candidateLimit,
    });
    return toUnassembledCandidates(rows.map(({ engagementScore: _score, ...post }) => post));
  }
  const conditions = buildBaseConditions(params.seenPostIds, since, ceiling);
  // Trending's second lane looks for rising public roots, not every new post.
  if (engagedOnly) conditions.push(gt(engagementRankSql(posts), 0));
  const boundary = await chronoCursorSql(params.chronologicalCursor);
  if (boundary) conditions.push(boundary);
  // Walking the originals-only index backwards avoids probing the
  // boost-heavy chronology. Only sort narrow keys before the limit;
  // hydrate the winning shells in the same statement and snapshot.
  const limit = params.candidateLimit ?? MtnConfig.feed.candidateSources.perSource.global;
  const winners = getDb()
    .select({ id: posts.id })
    .from(posts)
    .where(and(...withDiscoveryGuards(conditions, params)))
    .orderBy(desc(posts.createdAt), desc(posts.id))
    .limit(limit);
  return runSource(
    'global',
    [sql`${posts.id} = any(array(${winners}))`],
    limit,
    params.candidateLimit !== undefined,
  );
}

/**
 * Gather the multi-source For You candidate pool for an authenticated viewer.
 *
 * Returns a merged, de-duplicated array of candidate posts, bounded by
 * `maxPool`. Discovery sources exclude sensitive AND off-language posts at query
 * level (see {@link withDiscoveryGuards}); the merged pool also drops
 * sensitive/NSFW posts from every lane (including following). The result is fed
 * verbatim into the existing ranking pipeline.
 *
 * NEVER throws: every source soft-fails to empty, so the worst case is an empty
 * pool, which the caller handles via its never-blank `popular` fallback.
 */
export async function gatherForYouCandidates(
  params: GatherForYouCandidatesParams,
): Promise<CandidatePost[]> {
  const cfg = MtnConfig.feed.candidateSources;

  const [following, subscribedLists, affinity, topics, regionPosts, trending, global] =
    await Promise.all([
      gatherFollowingLane(params),
      gatherSubscribedListsLane(params),
      gatherAffinityLane(params),
      gatherTopicsLane(params),
      gatherRegionLane(params),
      gatherTrendingLane(params),
      gatherGlobalLane(params),
    ]);

  // Merge order = priority: TRUSTED (the viewer's chosen following/affinity
  // content) first, then DISCOVERY. A full `maxPool` clamp therefore keeps the
  // viewer's chosen content over pure discovery.
  //
  // SFW GUARD: For You must be uniformly SFW — sensitive/NSFW posts are dropped
  // from the merged pool covering EVERY source (including following and affinity).
  const sources: CandidatePost[][] = [
    following,
    subscribedLists,
    affinity,
    topics,
    regionPosts,
    trending,
    global,
  ];

  const merged = new Map<string, CandidatePost>();
  for (const posts_ of sources) {
    for (const post of posts_) {
      if (merged.size >= cfg.maxPool) break;
      const id = post?.id;
      if (!id || merged.has(id)) continue;
      // SFW guard: drop sensitive/NSFW from ALL sources.
      if (isSensitivePost(post)) continue;
      merged.set(id, post);
    }
    if (merged.size >= cfg.maxPool) break;
  }

  return Array.from(merged.values());
}
