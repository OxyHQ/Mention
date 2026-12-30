import { topicName } from '../../../../services/topics/topicNames';
import { topicLanguageMatches } from './topicLanguageWindow';
import { isTopicSlug } from '../../../../services/moderation/contentClassification/taxonomy';
import { discoverySafeSql } from '../../feedSafety';
import { audienceSql, discoveryLanguageSql, viewerLanguageFilter } from '../../feedLanguage';
import { belongsInSubject, timelineSubjects, selectedTopics } from '../../recommendation/interests';
import { eligibleActivitySubscriptionAuthors } from '../../../../services/notifications/activitySubscriptionInterest';
/**
 * For You + timeline source modules.
 *
 * These WRAP the pre-existing candidate-source queries (extracted per-lane from
 * `forYouCandidateSources.ts`) and the Following/List/Topic timeline queries.
 * `following` / `lists` / `topic` are shared between the ranked For You lanes and
 * their standalone chronological feeds; they branch on their params
 * (`timeline` / `listId` / `slug`). No new query logic is introduced here.
 */

import { MtnConfig, PostVisibility } from '@mention/shared-types';
import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../../../../db/postgres';
import { accountListMembers, posts } from '../../../../db/schema';
import { assemblePostRecords } from '../../../../db/posts/postRepository';
import { followedAuthorsSql } from '../../../../utils/postAuthorship';
import { LocalTtlCache } from '../../../../utils/localTtlCache';
import {
  normalizeTopicSlug,
  topicInWindowSql,
  topicPostIds,
} from '../../../../utils/postTopicMatch';
import {
  followedCommunitiesSql,
  notCollapsedCrosspostSql,
  videoPostSql,
} from '../../../../utils/feedQueryBuilder';
import { chronoCursorBoundary, chronoCursorSql, chronoOrderBy } from '../../CursorBuilder';
import { type ChronoAnchor, chronoKeyset, parseChronoCursor } from '../../../../utils/chronoCursor';
import { fetchWithRecencyFallback } from '../../../../utils/feedUtils';
import { logger } from '../../../../utils/logger';
import { canViewList, loadListVisibility } from '../../../../services/accounts/listAccess';
import type { CandidatePost, FeedEngineContext, SourceModule } from '../types';
import {
  type CandidateUserBehavior,
  type GatherForYouCandidatesParams,
  type PublicDiscoveryParams,
  gatherActivitySubscriptionsLane,
  gatherFollowingLane,
  gatherSubscribedListsLane,
  gatherAffinityLane,
  gatherTopicsLane,
  gatherRegionLane,
  gatherTrendingLane,
  gatherGlobalLane,
} from '../../feeds/forYouCandidateSources';

/**
 * Followed-authors + subscribed-list visibility match for the CHRONOLOGICAL
 * Following feed. Followed authors (and the viewer) may show PUBLIC or
 * FOLLOWERS_ONLY posts; subscribed-list-only authors show PUBLIC only (list
 * subscription is feed-inclusion, never a follow relationship). Extracted here
 * so the `following` source and the legacy `FollowingFeed` share one definition.
 */
export function buildFollowingVisibilitySql(
  currentUserId: string,
  followingIds: string[] = [],
  subscribedListMemberIds: string[] = [],
  since?: Date,
  followedCommunityIds: string[] = [],
): SQL {
  const followAuthorizedIds = Array.from(new Set([currentUserId, ...followingIds]));
  const publicOnlyListIds = Array.from(
    new Set(
      subscribedListMemberIds.filter(
        (id) => id !== currentUserId && !followAuthorizedIds.includes(id),
      ),
    ),
  );

  const followed = and(
    followedAuthorsSql(followAuthorizedIds, since),
    inArray(posts.visibility, [PostVisibility.PUBLIC, PostVisibility.FOLLOWERS_ONLY]),
  ) as SQL;

  // The public-only branches: subscribed lists, and the posts written in a
  // followed community by people the viewer may not follow. Each is added only
  // when it can match, so a viewer who has neither reads the plain follow clause.
  const publicOnly: SQL[] = [];
  if (publicOnlyListIds.length > 0) {
    publicOnly.push(
      and(
        followedAuthorsSql(publicOnlyListIds, since),
        eq(posts.visibility, PostVisibility.PUBLIC),
      ) as SQL,
    );
  }
  if (followedCommunityIds.length > 0) {
    publicOnly.push(followedCommunitiesSql(followedCommunityIds, since));
  }
  return publicOnly.length === 0 ? followed : (or(followed, ...publicOnly) as SQL);
}

function publicDiscoveryParams(ctx: FeedEngineContext, cap?: number): PublicDiscoveryParams {
  return {
    rankingAsOf: ctx.rankingAsOf,
    candidateLimit: ctx.paginationSession || ctx.chronological ? cap : undefined,
    chronologicalCursor: ctx.chronological ? ctx.cursor : undefined,
    viewerLanguages: ctx.viewerBaseLanguages,
    viewerId: ctx.currentUserId,
    seenPostIds: ctx.seenPostIds ?? [],
  };
}

/** Translate the engine context into For You lane params (null when anonymous). */
function forYouParams(ctx: FeedEngineContext, cap?: number): GatherForYouCandidatesParams | null {
  if (!ctx.currentUserId) return null;
  return {
    viewerId: ctx.currentUserId,
    ...publicDiscoveryParams(ctx, cap),
    followingIds: ctx.followingIds ?? [],
    activitySubscribedAuthorIds: eligibleActivitySubscriptionAuthors(
      ctx.activitySubscribedAuthorIds,
      ctx.userBehavior,
      [...(ctx.excludedAuthorIds ?? []), ...(ctx.viewerPrivacy?.blockedIds ?? [])],
    ),
    subscribedListMemberIds: ctx.subscribedListMemberIds,
    followedCommunityIds: ctx.followedCommunityIds,
    userBehavior: ctx.userBehavior as CandidateUserBehavior | undefined,
    viewerRegion: ctx.viewerRegion,
    oxyClient: ctx.privacyOxyClient,
  };
}

/** Run a chronological post scan with the shared keyset + order. */
async function fetchChrono(
  conditions: Array<SQL | undefined>,
  cursor: string | undefined,
  cap: number,
): Promise<CandidatePost[]> {
  const keyset = await chronoCursorSql(cursor);
  const where = keyset ? [...conditions, keyset] : conditions;

  const db = getDb();
  const rows = await db
    .select()
    .from(posts)
    .where(and(...where))
    .orderBy(...chronoOrderBy())
    .limit(cap);
  return assemblePostRecords(rows, db);
}

/**
 * CHRONOLOGICAL Following-feed query (public/followers-only + subscribed lists).
 *
 * Read through progressively wider windows below the page's own boundary (the
 * cursor's time, or now), widening only when a window cannot fill the page. The
 * window is what lets `followedAuthorsSql` read a RANGE of the authorship index
 * rather than every post the followed accounts ever wrote — see its docblock for
 * the measurement. A reader whose follows post rarely pays one or two extra
 * narrow reads before the unbounded one; everyone else pays one.
 */
async function gatherFollowingTimeline(
  ctx: FeedEngineContext,
  cap: number,
  directOnly = false,
  videoOnly = false,
): Promise<CandidatePost[]> {
  const { currentUserId, followingIds, subscribedListMemberIds, followedCommunityIds } = ctx;
  const listMemberIds = directOnly ? [] : subscribedListMemberIds;
  const communityIds = directOnly ? [] : followedCommunityIds;
  if (!currentUserId || (!followingIds?.length && !listMemberIds?.length && !communityIds?.length))
    return [];

  const run = (since: Date | undefined) =>
    fetchChrono(
      [
        buildFollowingVisibilitySql(
          currentUserId,
          followingIds,
          listMemberIds,
          since,
          communityIds,
        ),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
        // A chosen lane: the text language never filters it, a post's audience does.
        audienceSql(ctx),
        // Subscriptions (`following_videos`): top-level videos only, narrowed here so a page is
        // not spent on posts the `videoOnly` filter would drop.
        ...(videoOnly ? [videoPostSql()] : []),
      ],
      ctx.cursor,
      cap,
    );

  // A legacy id-only cursor carries no time to measure a window from; it is
  // read unbounded, as it always was.
  const parsed = parseChronoCursor(ctx.cursor);
  if (parsed && !parsed.createdAt) return run(undefined);
  return fetchWithRecencyFallback(cap, run, parsed?.createdAt?.getTime() ?? Date.now());
}

/**
 * CHRONOLOGICAL List-feed query (posts from an AccountList's members).
 *
 * Members are a junction TABLE, not an embedded id array, so this
 * reads `account_list_members` rather than the list row.
 */
async function gatherListTimeline(
  listId: string,
  ctx: FeedEngineContext,
  cap: number,
): Promise<CandidatePost[]> {
  let memberIds: string[] = [];
  try {
    // The same read rule `GET /lists/:id/timeline` applies: a private list's
    // members are its owner's alone, through this descriptor as anywhere else.
    const list = await loadListVisibility(listId);
    if (!list || !canViewList(list, ctx.currentUserId)) return [];
    const rows = await getDb()
      .select({ oxyUserId: accountListMembers.oxyUserId })
      .from(accountListMembers)
      .where(eq(accountListMembers.listId, listId))
      .orderBy(accountListMembers.position);
    memberIds = rows.map((row) => row.oxyUserId);
  } catch (error) {
    logger.warn('[lists source] Failed to load list', { listId, error });
    return [];
  }
  if (!memberIds.length) return [];

  return fetchChrono(
    [
      inArray(posts.oxyUserId, memberIds),
      eq(posts.visibility, 'public'),
      eq(posts.status, 'published'),
      notCollapsedCrosspostSql(),
      audienceSql(ctx),
    ],
    ctx.cursor,
    cap,
  );
}

// History searches are identical across viewers and languages. Keep a
// bounded prefix of public candidate ids and its raw progress per process.
// Never retain a post, a viewer's choices or a permission decision.
const HISTORY_TTL_MS = 5 * 60_000;
const topicHistory = new LocalTtlCache<{
  ids: string[];
  through: ChronoAnchor;
  expiresAt: number;
}>({ maxEntries: 128, ttlMs: HISTORY_TTL_MS });

/**
 * CHRONOLOGICAL Topic-feed query. Matches the SAME post set TrendingService
 * counts for the slug: a post is on the topic through EITHER the registry-linked
 * `post_classification_topic_refs.name` OR the slug-only
 * `posts.classification_topics` (see {@link topicSlugSql}). Matching only the
 * slug array here was the "topic trends but its page is empty" bug — a post
 * classified with a canonical ref but no matching slug in the array was counted
 * as trending yet never returned by this feed.
 */
async function gatherTopicTimeline(
  slug: string,
  ctx: FeedEngineContext,
  cap: number,
): Promise<CandidatePost[]> {
  const db = getDb();
  const publicPost = and(eq(posts.visibility, 'public'), eq(posts.status, 'published'));
  const after = await chronoCursorBoundary(ctx.cursor);
  const scope = and(publicPost, after && chronoKeyset(posts, after));
  // Keep the chronological index walk independent of language. Apply
  // readability to the bounded set before limiting its matches and
  // never resume one audience at another audience's history boundary.
  const languages = viewerLanguageFilter(ctx.viewerBaseLanguages);
  const readable = discoveryLanguageSql(ctx);
  const key = JSON.stringify([normalizeTopicSlug(slug), languages?.sort()]);
  const history = ctx.cursor ? undefined : topicHistory.get(key);
  const match = and(readable, topicInWindowSql(slug, posts.id, posts.classificationTopics));
  // Read the exact next prefix of post_public_chrono_v1. Apply the keyset
  // inside the limit so a deep page costs the same as the first one.
  const recent = db
    .select({
      id: posts.id,
      topics: posts.classificationTopics,
      createdAt: posts.createdAt,
      readable: (readable ?? sql`true`).as('readable'),
    })
    .from(posts)
    .where(
      and(
        scope,
        notCollapsedCrosspostSql(),
        history ? chronoKeyset(posts, history.through, 'asc') : undefined,
      ),
    )
    .orderBy(...chronoOrderBy())
    .limit(4096)
    .as('recent');
  const matches = db
    .select({ id: recent.id })
    .from(recent)
    .where(and(sql`${recent.readable}`, topicInWindowSql(slug, recent.id, recent.topics)))
    .orderBy(sql`${recent.createdAt} desc nulls last`, sql`${recent.id} desc nulls last`)
    .limit(cap);
  // Always refresh the newest window. Re-read cached candidates beside
  // those ids with the current publication, crosspost and membership rules.
  const eligible = history
    ? and(
        scope,
        notCollapsedCrosspostSql(),
        match,
        sql`${posts.id} = any(array(${matches}) || ${sql.param(history.ids)}::text[])`,
      )
    : sql`${posts.id} = any(array(${matches}))`;
  const rows = await db
    .select()
    .from(posts)
    .where(eligible)
    .orderBy(...chronoOrderBy())
    .limit(cap);
  if (rows.length === cap) return assemblePostRecords(rows, db);

  // The live head above still wins after a new post or a reclassification.
  // A shared language prefix fills sparse categories, never a permission
  // decision. Re-read and reclassify the few winners after edits/deletions.
  const subject = topicName(slug);
  // Even if an earlier cold lookup had to resume the historical scan,
  // keep checking for a completed language window on later requests.
  // Charge cold language reads to the same budget as the exact history
  // scan. An empty result can still continue to older unlabelled posts.
  const started = performance.now();
  let inferredThrough: ChronoAnchor | undefined;
  if ((!ctx.cursor || after) && languages?.length && isTopicSlug(subject)) {
    const window = await topicLanguageMatches(languages, subject, cap, after);
    if (window) {
      const hints = window.ids;
      const live = new Set(rows.map((row) => row.id));
      if (hints.length) {
        const combined = await db
          .select()
          .from(posts)
          .where(
            and(
              scope,
              readable,
              discoverySafeSql(),
              notCollapsedCrosspostSql(),
              inArray(posts.id, [...new Set([...live, ...hints.slice(0, cap * 2)])]),
            ),
          )
          .orderBy(...chronoOrderBy())
          .limit(cap + 1);
        const selected = (await assemblePostRecords(combined, db)).filter(
          (post) => live.has(post.id) || timelineSubjects(post).includes(subject),
        );
        if (selected.length >= cap) return selected.slice(0, cap);
        if (selected.length) {
          const through = combined.length > cap ? combined.at(-1) : window.through;
          if (through) ctx.onScanLimit?.({ id: through.id, createdAt: through.createdAt });
          return selected;
        }
      }
      if (!window.through) return assemblePostRecords(rows, db);
      inferredThrough = window.through;
    }
  }

  // Check cardinality without sorting or joining the history. An exhausted
  // index probe gives the complete set of ids even for very old topics.
  // Never run the unbounded historical semi-join on a sparse *recent* page:
  // a popular historical topic can have no recent posts at all.
  const probeLimit = 256 + 1;
  const probe = history ? undefined : await topicPostIds(slug).limit(probeLimit);
  if (probe && probe.length < probeLimit) {
    if (!probe.length) {
      if (inferredThrough) ctx.onScanLimit?.(inferredThrough);
      return [];
    }
    const sparse = await db
      .select()
      .from(posts)
      .where(
        and(
          scope,
          notCollapsedCrosspostSql(),
          inArray(
            posts.id,
            probe.map((row) => row.id),
          ),
          match,
        ),
      )
      .orderBy(...chronoOrderBy())
      .limit(cap);
    if (!sparse.length && inferredThrough) ctx.onScanLimit?.(inferredThrough);
    return assemblePostRecords(sparse, db);
  }

  // Seek successive bounded ranges on the public chronology. Look up the
  // far edge using just the index. The engine can resume even across a gap
  // with no hits. Never use a topic match as a proxy for the scan boundary.
  let range = history ? and(publicPost, chronoKeyset(posts, history.through)) : scope;
  const collected = history ? rows : [];
  let through: ChronoAnchor | undefined;
  const maxRanges = 12;
  const rangeSize = 16384;
  for (let step = 0; step < maxRanges; step++) {
    const [edge] = await db
      .select({ id: posts.id, createdAt: posts.createdAt })
      .from(posts)
      .where(range)
      .orderBy(...chronoOrderBy())
      .offset(rangeSize - 1)
      .limit(1);
    const lower = edge
      ? sql`(${posts.createdAt}, ${posts.id}) >= (${edge.createdAt.toISOString()}::timestamptz, ${edge.id}::text)`
      : undefined;
    const batch = await db
      .select()
      .from(posts)
      .where(and(range, lower, notCollapsedCrosspostSql(), match))
      .orderBy(...chronoOrderBy())
      .limit(cap - collected.length);
    collected.push(...batch);
    if (collected.length >= cap) {
      through = collected.at(-1);
      break;
    }
    if (!edge) break;
    // Allow a thin cold page one extra second. Later requests resume at
    // this edge instead of spending their whole budget on the same gap.
    const budget = collected.length < Math.min(5, cap) ? 2800 : 1800;
    if (step + 1 === maxRanges || performance.now() - started >= budget) {
      through = edge;
      ctx.onScanLimit?.(edge);
      break;
    }
    range = and(publicPost, chronoKeyset(posts, edge));
  }
  if (!ctx.cursor && through && collected.length <= MtnConfig.feed.maxLimit + 1) {
    // A refill must not extend the lifetime of an older snapshot. Concurrent
    // builds must not replace a deeper scan with a shallower one.
    const previous = topicHistory.get(key);
    if (!previous || previous === history || previous.through.createdAt > through.createdAt) {
      const expiresAt = history?.expiresAt ?? Date.now() + HISTORY_TTL_MS;
      topicHistory.set(
        key,
        {
          ids: collected.map((row) => row.id),
          through: { id: through.id, createdAt: through.createdAt },
          expiresAt,
        },
        expiresAt - Date.now(),
      );
    }
  }
  // The engine uses the nearest of the reported boundaries. Exact tag
  // lookup may have read much further than the text classifier.
  if (!collected.length && inferredThrough) ctx.onScanLimit?.(inferredThrough);
  return assemblePostRecords(collected, db);
}

/**
 * Run a For You lane for the viewer, returning `[]` when anonymous. The lane
 * results are typed as the shared engine {@link CandidatePost}.
 */
async function runForYouLane(
  ctx: FeedEngineContext,
  lane: (p: GatherForYouCandidatesParams) => Promise<CandidatePost[]>,
  cap?: number,
): Promise<CandidatePost[]> {
  const p = forYouParams(ctx, cap);
  if (!p) return [];
  if (lane === gatherTopicsLane)
    p.selectedTopics = ctx.readerInterests?.selected ?? selectedTopics(ctx);
  return lane(p);
}

/**
 * `following`: the viewer's followed authors. Ranked For You lane by default;
 * the chronological Following-feed query when `params.timeline === true`.
 */
export const followingSource: SourceModule = {
  id: 'following',
  kind: 'source',
  userComposable: false,
  // TRUSTED: the viewer's own follow graph is never subjected to the discovery gate.
  trusted: true,
  gather: async (ctx, params, cap) => {
    if (params.timeline === true) {
      return gatherFollowingTimeline(
        ctx,
        cap,
        params.directOnly === true,
        params.videoOnly === true,
      );
    }
    return runForYouLane(ctx, gatherFollowingLane, cap);
  },
};

/**
 * `lists`: subscribed-list authors (ranked For You lane) OR a specific list's
 * members (chronological List feed) when `params.listId` is set.
 */
export const listsSource: SourceModule = {
  id: 'lists',
  kind: 'source',
  userComposable: false,
  // TRUSTED: subscribed-list authors are a viewer-chosen inclusion, never gated.
  trusted: true,
  gather: async (ctx, params, cap) => {
    if (typeof params.listId === 'string' && params.listId) {
      return gatherListTimeline(params.listId, ctx, cap);
    }
    return runForYouLane(ctx, gatherSubscribedListsLane, cap);
  },
};

/**
 * `topic`: classified-topic match. Ranked For You lane (viewer's preferred
 * topics) by default; chronological Topic feed for a specific `params.slug`.
 */
export const topicSource: SourceModule = {
  id: 'topic',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, params, cap) => {
    if (typeof params.slug === 'string' && params.slug) {
      const result = await gatherTopicTimeline(params.slug, ctx, cap);
      const subject = topicName(params.slug);
      if (!isTopicSlug(subject)) return result;
      const visible = result.filter((post) => belongsInSubject(post, subject));
      // A filtered overfetch still has more history below its raw tail.
      if (visible.length < result.length && result.length === cap) {
        const last = result[result.length - 1];
        ctx.onScanLimit?.({ id: last.id, createdAt: last.createdAt });
      }
      return visible;
    }
    return runForYouLane(ctx, gatherTopicsLane, cap);
  },
};

/** `affinity`: For You ranked lane — posts from authors the viewer engages with. */
export const affinitySource: SourceModule = {
  id: 'affinity',
  kind: 'source',
  userComposable: false,
  // TRUSTED to the discovery GATE — the viewer's own engagement vouches for these
  // authors' quality. NOT trusted for LANGUAGE: the lane excludes everyone the
  // viewer follows, so it is people they never chose, and `gatherAffinityLane`
  // filters it. See `feedLanguage.ts`.
  trusted: true,
  // Its authors come from learned interest as well as from relationships, so the
  // recommendation screen judges those the viewer never chose.
  recommendsUnchosen: true,
  gather: async (ctx, _params, cap) => runForYouLane(ctx, gatherAffinityLane, cap),
};

/** `region`: For You ranked lane — posts in the viewer's learned region. */
export const regionSource: SourceModule = {
  id: 'region',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, _params, cap) => runForYouLane(ctx, gatherRegionLane, cap),
};

/** `trending`: For You ranked lane — recent high-engagement posts. */
export const trendingSource: SourceModule = {
  id: 'trending',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, _params, cap) => gatherTrendingLane(publicDiscoveryParams(ctx, cap)),
};

/** `globalDiscovery`: For You ranked lane — recent public SFW posts (serendipity). */
export const globalDiscoverySource: SourceModule = {
  id: 'globalDiscovery',
  kind: 'source',
  userComposable: true,
  gather: async (ctx, params, cap) =>
    gatherGlobalLane(publicDiscoveryParams(ctx, cap), params?.engagedOnly === true),
};

/** Bell subscribers explicitly chose these authors; access remains public-only. */
export const activitySubscriptionsSource: SourceModule = {
  id: 'activitySubscriptions',
  kind: 'source',
  userComposable: false,
  trusted: true,
  gather: async (ctx, _params, cap) => runForYouLane(ctx, gatherActivitySubscriptionsLane, cap),
};

export const forYouSourceModules: SourceModule[] = [
  activitySubscriptionsSource,
  followingSource,
  listsSource,
  topicSource,
  affinitySource,
  regionSource,
  trendingSource,
  globalDiscoverySource,
];
