import type { Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { getBaseLanguage, getPrimaryLanguage } from '@oxy.so/core';
import { and, asc, desc, eq, gte, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { PostVisibility } from '@mention/shared-types';
import { qualified } from '@oxy.so/db';
import { getDb, type Transaction } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { feedInteractions } from '../db/schema/feeds';
import { ACTIVITY_RAW_MAX_DAYS } from '../services/engagement/accountActivity';
import { postAuthorships, postContentVariants } from '../db/schema/postContent';
import { userSettings } from '../db/schema/userProfile';
import { logger } from '../utils/logger';
import { inferenceChat } from '../utils/inference';
import { getRuntimeOxyClient } from '../runtime/oxyClient';
import { userPreferenceService } from '../services/feed/UserPreferenceService';
import { recordDedupedView } from '../services/engagement/feedViewCounter';
import { validateRequired } from '../utils/apiHelpers';
import { queryInt, queryString } from '../utils/queryParams';
import { checkFollowAccess, requiresAccessCheck, ProfileVisibility } from '../utils/privacyHelpers';
import { callerAccountAccess } from '../utils/oxyHelpers';
import { postManagementRefusal } from '../services/posts/access/postManagementAccess';
import { canRequestReadPost } from '../services/posts/access/postReadAccess';
import { viewerOperatesAccount } from '../services/accounts/operatedAccountAccess';
import { LocalTtlCache } from '../utils/localTtlCache';
import { notCatalogPostSql } from '../services/watch/catalogPost';
import {
  FOLLOWER_HISTORY_MAX_DAYS,
  type FollowerCountSample,
  backfillFromSnapshots,
  buildFollowerSeries,
  countRemoteFollowersGained,
  readFollowerHistory,
  recordFollowerSamples,
  sampleFromSummary,
  shiftDay,
  utcDay,
} from '../services/accounts/followerHistory';
import { resolveUserSummaries } from '../services/posts/PostHydrationService';
import { typeIsNotRepost } from '../utils/repostType';
import {
  nodeinfoLocalUsersCached,
  nodeinfoStatisticsCached,
} from '../services/federation/nodeinfoCache';

/**
 * Language the AI weekly summary is written in when the viewer's Oxy account
 * declares no language (ISO 639-1 base code, matching what the prompt expects).
 */
const DEFAULT_SUMMARY_LANGUAGE = 'en';

/** Trailing window the statistics endpoints report on when `?days` is absent. */
const DEFAULT_STATS_WINDOW_DAYS = 30;
const MAX_STATS_WINDOW_DAYS = 366;
const STATISTICS_QUERY_MAX_TIME_MS = 3_000;
const STATISTICS_CACHE_TTL_MS = 30_000;
const STATISTICS_CACHE_MAX_ENTRIES = 500;

/** How many posts the `topPosts` leaderboard returns. */
const TOP_POSTS_LIMIT = 10;

/** Characters of the primary body a `topPosts` row carries as its `snippet`. */
const TOP_POST_SNIPPET_LENGTH = 140;

/** What the `topPosts` leaderboard ranks by: `?sort=views`, else engagement. */
type TopPostsSort = 'engagement' | 'views';

function requestedTopPostsSort(value: unknown): TopPostsSort {
  return queryString(value) === 'views' ? 'views' : 'engagement';
}

/**
 * `sum(column)` as a JS NUMBER.
 *
 * Postgres widens `sum(integer)` to `bigint`, and postgres.js hands a `bigint`
 * back as a STRING — which `res.json` would ship as `"41"` where the wire
 * contract is `41`. `mapWith(Number)` is what keeps the wire type a number;
 * `coalesce` supplies "no matching rows ⇒ 0" rather than `null`.
 */
function sumOf(column: AnyPgColumn): SQL<number> {
  return sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);
}

/** `count(*)` as a JS number, for the same bigint-is-a-string reason. */
function countAll(): SQL<number> {
  return sql<number>`count(*)`.mapWith(Number);
}

/**
 * The UTC day a post belongs to, formatted `YYYY-MM-DD`.
 *
 * The response ships `{ date: string }` and the client renders it, so this is a
 * wire format, not an internal grouping key. `at time zone 'UTC'` converts the
 * `timestamptz` to a UTC wall-clock timestamp and `to_char` zero-pads every
 * field, which is what `%Y-%m-%d` did. It goes through the query BUILDER rather
 * than `db.execute` on purpose: `db.execute` bypasses drizzle's column mappers,
 * and every other column in these rows is a count that would come back a string.
 */
const utcDayBucket = sql<string>`to_char(${posts.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;

interface DateRange {
  startDate: Date;
  endDate: Date;
}

function getDateRange(days: number = DEFAULT_STATS_WINDOW_DAYS): DateRange {
  const endDate = new Date();
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);
  return { startDate, endDate };
}

function requestedStatsDays(value: unknown): number {
  const parsed = queryInt(value);
  return parsed === undefined
    ? DEFAULT_STATS_WINDOW_DAYS
    : Math.min(MAX_STATS_WINDOW_DAYS, Math.max(1, parsed));
}

/**
 * Run statistics reads inside one transaction carrying a statement timeout.
 *
 * The timeout bounds every read, and the transaction does a second job:
 * independent queries on separate pooled connections could disagree with each
 * other — a post created between them would be counted by one branch and not
 * another. One transaction gives them ONE snapshot.
 *
 * `set_config(..., true)` is the parameterisable spelling of `SET LOCAL`; `SET`
 * itself takes no bind parameters.
 */
/**
 * The posts `userId` owns, created inside `[start, end]` — joined from
 * `post_authorships` to `posts`.
 *
 * The window is read off the AUTHORSHIP row's copy of the timestamp, with the
 * owner's `accepted` status, so `post_authorships_author_chrono_idx` (author,
 * status, created) answers the whole range and `posts` is probed only for the
 * rows inside it — the shape `fetchAuthored` uses. Filtering `posts.created_at`
 * instead walked every post the author ever made and probed `posts` for each:
 * 957 ms and 2,903 probes for a prolific account in production, past the 3 s
 * statement timeout for larger ones, against 24 ms and 746 probes this way. The
 * copy equals `posts.created_at` by construction (`authorshipChronoSync.test.ts`).
 *
 * Legacy/imported owner rows can have a null timestamp copy. Fall back to the
 * canonical `posts.created_at` only for those rows; the common branch remains
 * a direct range predicate on the author chronology index.
 * `post_authorships_one_owner_per_post` keeps the join from fanning a post out
 * into two rows.
 */
function ownedPostsCreatedBetween(userId: string, start: Date, end: Date): SQL | undefined {
  return and(
    eq(postAuthorships.oxyUserId, userId),
    eq(postAuthorships.status, 'accepted'),
    eq(postAuthorships.role, 'owner'),
    // A catalog film is the catalog's, never part of @mention's own posting (docs/film-catalog.md).
    notCatalogPostSql(),
    or(
      and(gte(postAuthorships.postCreatedAt, start), lte(postAuthorships.postCreatedAt, end)),
      and(
        isNull(postAuthorships.postCreatedAt),
        gte(posts.createdAt, start),
        lte(posts.createdAt, end),
      ),
    ),
  );
}

async function withStatisticsTimeout<T>(run: (tx: Transaction) => Promise<T>): Promise<T> {
  return getDb().transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('statement_timeout', ${String(STATISTICS_QUERY_MAX_TIME_MS)}, true)`,
    );
    return run(tx);
  });
}

/**
 * The post's PRIMARY rendition body.
 *
 * `resolveVariant(content)` with no requested tag resolves to the primary
 * author variant, which the schema stores as `position = 0`
 * (`post_content_variants` — "0 is the PRIMARY"). Selecting it directly
 * beats loading every variant to throw all but one away.
 *
 * `qualified(posts.id)` is defensive, and this is the shape it defends
 * against: measured against drizzle's own output, a `sql` subquery in the
 * SELECT list of a single-table, JOIN-FREE statement renders every column
 * BARE — `where "post_id" = "id"` — so both names resolve against
 * `post_content_variants` and the subquery returns NULL for every post with
 * no error at all. Both statements that select it (the `topPosts` leaderboard
 * and the weekly summary) carry a join, which makes drizzle qualify
 * everything, so today the two spellings compile identically; drop the join
 * and the bare form starts losing data silently.
 */
const primaryBody = sql<string | null>`(
  select ${postContentVariants.body}
  from ${postContentVariants}
  where ${postContentVariants.postId} = ${qualified(posts.id)}
    and ${postContentVariants.position} = 0
  limit 1
)`;

/** A readable one-line excerpt of a primary body, or null for a post with no text. */
function postSnippet(body: string | null): string | null {
  const text = (body ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > TOP_POST_SNIPPET_LENGTH
    ? `${text.slice(0, TOP_POST_SNIPPET_LENGTH - 1).trimEnd()}…`
    : text;
}

interface UserStatisticsPayload {
  period: { startDate: string; endDate: string; days: number };
  overview: {
    totalPosts: number;
    totalViews: number;
    totalInteractions: number;
    engagementRate: number;
    averageEngagementPerPost: number;
  };
  interactions: { likes: number; replies: number; boosts: number; shares: number };
  dailyBreakdown: Array<{
    date: string;
    views: number;
    likes: number;
    replies: number;
    boosts: number;
    interactions: number;
  }>;
  topPosts: Array<{
    postId: string;
    views: number;
    likes: number;
    replies: number;
    boosts: number;
    engagement: number;
    createdAt: Date;
    /** The start of the post's primary body, whitespace collapsed; null when it has none. */
    snippet: string | null;
  }>;
  postsByType: Record<string, number>;
}

const statisticsCache = new LocalTtlCache<UserStatisticsPayload>({
  ttlMs: STATISTICS_CACHE_TTL_MS,
  maxEntries: STATISTICS_CACHE_MAX_ENTRIES,
});

function rounded(value: number): number {
  return Number(value.toFixed(2));
}

/**
 * The owner statistics.
 *
 * ONE filter (posts this user OWNS, created inside the window) read TWICE, in one
 * transaction (see {@link withStatisticsTimeout} for why the transaction, not
 * `Promise.all`, is the faithful shape):
 *
 *  - a `grouping sets ((day), (type))` aggregate, which returns the per-day series
 *    and the per-type counts from a single scan. The overview totals are the sums
 *    of the per-day rows: every matched post falls in exactly one UTC day, so the
 *    days partition the matched set and their sums ARE the totals (a JS sum of
 *    per-day integer sums is exact far past any real count).
 *  - the top-N leaderboard, a different grain (rows, not groups) with its own
 *    order and limit.
 *
 * The totals are never read off the `topPosts` branch: its `topRows.length` is
 * the size of the PAGE (10 for a user with 12 posts), not of the matched set.
 */
async function queryUserStatistics(
  userId: string,
  days: number,
  sort: TopPostsSort = 'engagement',
): Promise<UserStatisticsPayload> {
  const cacheKey = `${userId}:${days}:${sort}`;
  const cached = statisticsCache.get(cacheKey);
  if (cached) return cached;

  const { startDate, endDate } = getDateRange(days);

  const ownedInWindow = ownedPostsCreatedBetween(userId, startDate, endDate);

  // `likes + replies + boosts + shares`, the `$add` both the daily and the
  // top-post branches computed. Integer arithmetic on integer columns, so it
  // needs no numeric mapping.
  const engagementExpr = sql<number>`(${posts.statsLikesCount} + ${posts.statsCommentsCount} + ${posts.statsRepostsCount} + ${posts.statsSharesCount})`;

  // `$ifNull: ['$type', 'text']` — a coalesced GROUP KEY, not a plain
  // `group by type`. `posts.type` is NOT NULL DEFAULT 'text' in this schema, so
  // the coalesce cannot change an answer today; it is kept because it is what
  // the source predicate says, and a nullable `type` arriving later must bucket
  // as `text` rather than silently forming a `null` key.
  const typeBucket = sql<string>`coalesce(${posts.type}, 'text')`;

  const facets = await withStatisticsTimeout(async (tx) => {
    // Day rows have `byDay = true` and a null `type`; type rows the reverse.
    // `grouping()` tells them apart (not the null), and the order lists every
    // day row by date, then every type row by type.
    const groupedRows = await tx
      .select({
        byDay: sql<boolean>`grouping(${utcDayBucket}) = 0`,
        date: utcDayBucket,
        type: typeBucket,
        postCount: countAll(),
        views: sumOf(posts.statsViewsCount),
        likes: sumOf(posts.statsLikesCount),
        replies: sumOf(posts.statsCommentsCount),
        boosts: sumOf(posts.statsRepostsCount),
        shares: sumOf(posts.statsSharesCount),
      })
      .from(posts)
      .innerJoin(postAuthorships, eq(postAuthorships.postId, posts.id))
      .where(ownedInWindow)
      .groupBy(sql`grouping sets ((${utcDayBucket}), (${typeBucket}))`)
      // `$sort: { date: 1 }` sorted the FORMATTED string; so does this. The two
      // orders coincide because `YYYY-MM-DD` is lexicographically chronological.
      // The type order makes the key order of `postsByType` plan-independent.
      .orderBy(sql`grouping(${utcDayBucket})`, asc(utcDayBucket), asc(typeBucket));

    const topRows = await tx
      .select({
        postId: posts.id,
        views: posts.statsViewsCount,
        likes: posts.statsLikesCount,
        replies: posts.statsCommentsCount,
        boosts: posts.statsRepostsCount,
        engagement: engagementExpr,
        createdAt: posts.createdAt,
        primaryBody,
      })
      .from(posts)
      .innerJoin(postAuthorships, eq(postAuthorships.postId, posts.id))
      .where(ownedInWindow)
      // `id` is not pagination protection (there is no offset here — this is one
      // bounded leaderboard); it makes WHICH posts tie into the last slot
      // reproducible instead of plan-dependent.
      .orderBy(
        desc(sort === 'views' ? posts.statsViewsCount : engagementExpr),
        desc(posts.createdAt),
        desc(posts.id),
      )
      .limit(TOP_POSTS_LIMIT);

    return {
      dailyRows: groupedRows.filter((row) => row.byDay),
      typeRows: groupedRows.filter((row) => !row.byDay),
      topRows,
    };
  });

  const totals = { posts: 0, views: 0, likes: 0, replies: 0, boosts: 0, shares: 0 };
  for (const row of facets.dailyRows) {
    totals.posts += row.postCount;
    totals.views += row.views;
    totals.likes += row.likes;
    totals.replies += row.replies;
    totals.boosts += row.boosts;
    totals.shares += row.shares;
  }
  const totalInteractions = totals.likes + totals.replies + totals.boosts + totals.shares;
  const value: UserStatisticsPayload = {
    period: {
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString(),
      days,
    },
    overview: {
      totalPosts: totals.posts,
      totalViews: totals.views,
      totalInteractions,
      engagementRate: rounded(totals.views > 0 ? (totalInteractions / totals.views) * 100 : 0),
      averageEngagementPerPost: rounded(totals.posts > 0 ? totalInteractions / totals.posts : 0),
    },
    interactions: {
      likes: totals.likes,
      replies: totals.replies,
      boosts: totals.boosts,
      shares: totals.shares,
    },
    // `shares` fed the `interactions` sum and was then `$unset` — it is summed
    // here and dropped from the emitted row for the same reason.
    dailyBreakdown: facets.dailyRows.map((row) => ({
      date: row.date,
      views: row.views,
      likes: row.likes,
      replies: row.replies,
      boosts: row.boosts,
      interactions: row.likes + row.replies + row.boosts + row.shares,
    })),
    topPosts: facets.topRows.map((row) => ({
      postId: row.postId,
      views: row.views,
      likes: row.likes,
      replies: row.replies,
      boosts: row.boosts,
      engagement: row.engagement,
      createdAt: row.createdAt,
      snippet: postSnippet(row.primaryBody),
    })),
    postsByType: Object.fromEntries(
      facets.typeRows.map(({ type, postCount }) => [type, postCount]),
    ),
  };
  statisticsCache.set(cacheKey, value);
  return value;
}

/** Either the account these numbers are about, or the refusal to answer with. */
type StatisticsSubject =
  | { ok: true; subjectId: string }
  | { ok: false; status: number; message: string };

/**
 * WHOSE numbers a period-scoped statistics request is asking for.
 *
 * Without `?accountId`, the session — which is every request the app made before
 * channels had a page. With it, the named account, once the caller is confirmed
 * to operate it.
 *
 * ── WHY A PARAMETER WAS THE MISSING PIECE, AND NOT THE AGGREGATION ────────────
 *
 * The account-level query below already attributes a channel's posts correctly:
 * it matches `authorship` on the `owner` entry, and a channel post's owner IS the
 * channel (`PostCreationService` resolves `authorId` through the publish-as gate
 * and builds `authorship` from it, recording the human as `writtenByOxyUserId`
 * OUTSIDE the array). So a channel's totals were always computable and were never
 * reachable: the subject was hard-wired to `req.user.id`, and `isDelegatedActAsEligibleKind`
 * refuses `channel`, so no session's subject can ever BE a channel. The numbers
 * were correct and unaskable — which is why this takes a subject rather than
 * touching the pipeline.
 *
 * What stays out of reach is the per-WRITER split of a channel's numbers. Nothing
 * here reports "how did MY posts for this channel do": `writtenByOxyUserId` is a
 * disclosure the channel consents to per post (`channel.signPosts`), not a
 * reporting dimension, and slicing a shared account's performance by contributor
 * would publish a leaderboard over people who agreed only to be named.
 *
 * ── THE AUTHORITY ─────────────────────────────────────────────────────────────
 *
 * {@link viewerOperatesAccount}, which is {@link assertCanPublishAsAccount} under
 * another name — the same gate that decides who may publish as the account and who
 * may manage what it published. Reusing it settles "which members" with the answer
 * the server already enforces rather than a new one: any ACTIVE member of a
 * channel (a channel can never be acted as, so membership is the whole right over
 * it), and an `account:act_as` holder for an organization / project / bot. A
 * personal account that is not the caller is refused whoever asks.
 *
 * IT FAILS CLOSED HERE, and that is the same boolean landing the other way up
 * rather than a contradiction. `viewerOperatesAccount` documents itself as failing
 * toward ALLOWING, because its first callers ask it whether to permit a PROTECTIVE
 * action (block, report, mute) that a non-operator should keep. This asks the
 * opposite kind of question — may I READ this account's private performance — so
 * the identical `false` refuses instead of permitting. Every unknown answer, an
 * Oxy outage included, therefore withholds the numbers.
 *
 * The one cost of that reuse: it collapses Oxy's 503 into a plain refusal, so an
 * outage reads as "you do not operate this account" rather than "try again". A
 * second membership reader that preserved the distinction would be a second
 * answer to the authorization question, and whichever of the two was wrong would
 * be wrong about who may read a private dashboard — so the accurate status is
 * deliberately the thing given up.
 */
export async function resolveStatisticsSubject(req: AuthRequest): Promise<StatisticsSubject> {
  const callerId = req.user?.id;
  if (!callerId) {
    return { ok: false, status: 401, message: 'Unauthorized' };
  }

  const requested = queryString(req.query.accountId)?.trim();
  // Naming your own account is naming none — the same short-circuit the publish-as
  // gate makes, so the ordinary request costs no lookup.
  if (!requested || requested === callerId) {
    return { ok: true, subjectId: callerId };
  }

  const operates = await viewerOperatesAccount({
    targetOxyUserId: requested,
    callerId,
    accountAccess: callerAccountAccess(req),
  });
  if (!operates) {
    return { ok: false, status: 403, message: 'You do not have access to that account’s insights' };
  }
  return { ok: true, subjectId: requested };
}

/**
 * Get account statistics (overall analytics)
 * Shows post views, interactions, and engagement ratios for the viewer, or for an
 * account they operate when `?accountId` names one.
 */
export const getUserStatistics = async (req: AuthRequest, res: Response) => {
  try {
    const subject = await resolveStatisticsSubject(req);
    if (!subject.ok) {
      return res.status(subject.status).json({ message: subject.message });
    }

    const days = requestedStatsDays(req.query.days);
    const sort = requestedTopPostsSort(req.query.sort);
    res.json(await queryUserStatistics(subject.subjectId, days, sort));
  } catch (error) {
    logger.error('Error fetching user statistics:', error);
    res.status(500).json({
      message: 'Error fetching user statistics',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get a user's posting activity bucketed per UTC day (GitHub-style heatmap).
 *
 * PUBLIC profile data — keyed by the `:userId` path param, the same way public
 * profile stats (follower counts, profile-design counts) are exposed. Optional
 * auth: `req.user` is populated when a session is present but never required.
 * The target user's profile visibility is respected exactly like the public
 * profile-design counts: a private / followers-only profile returns an empty
 * activity set unless the viewer is the owner or an approved follower.
 */
export const getUserActivity = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.params.userId as string;
    const validationError = validateRequired(userId, 'userId');
    if (validationError) {
      return res.status(400).json({ message: validationError });
    }

    // Clamp the requested window to a sane range. Default 365 (a full year of the
    // heatmap); min 30, max 366.
    const rawDays = queryInt(req.query.days);
    const days = rawDays === undefined ? 365 : Math.min(366, Math.max(30, rawDays));

    // Respect the target user's profile visibility — mirrors the public
    // profile-design stats. For a private / followers-only profile the viewer
    // must be the owner or an approved follower; otherwise the activity is empty.
    const currentUserId = req.user?.id;
    if (currentUserId !== userId) {
      const [settings] = await getDb()
        .select({ profileVisibility: userSettings.privacyProfileVisibility })
        .from(userSettings)
        .where(eq(userSettings.oxyUserId, userId))
        .limit(1);
      const profileVisibility = settings?.profileVisibility || ProfileVisibility.PUBLIC;
      if (requiresAccessCheck(profileVisibility)) {
        if (!currentUserId) {
          return res.json({ activity: [] });
        }
        const hasAccess = await checkFollowAccess(currentUserId, userId);
        if (!hasAccess) {
          return res.json({ activity: [] });
        }
      }
    }

    // Window boundary in UTC — end of today minus `days`. The request timezone is
    // never read; both the boundary and the per-day buckets are computed in UTC.
    const now = new Date();
    const endOfToday = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999),
    );
    const startDate = new Date(endOfToday.getTime() - days * 24 * 60 * 60 * 1000);

    // Count authored posts per UTC day: original posts + replies + quotes, but
    // NOT boosts/reposts (a repost is a `type: 'boost'` post that carries no
    // authored content). Scoped to the user's public, published posts so it stays
    // consistent with the public profile-design counts and never leaks
    // followers-only/private content. Only days with count > 0 are returned; the
    // client fills the gaps.
    //
    // Keyed on the DENORMALIZED `posts.oxy_user_id`, not the authorship join the
    // owner statistics above use — the two answer different questions (this one excludes posts a user only
    // collaborates on).
    const activity = await withStatisticsTimeout((tx) =>
      tx
        .select({ date: utcDayBucket, count: countAll() })
        .from(posts)
        .where(
          and(
            eq(posts.oxyUserId, userId),
            eq(posts.visibility, PostVisibility.PUBLIC),
            eq(posts.status, 'published'),
            typeIsNotRepost(posts.type),
            gte(posts.createdAt, startDate),
          ),
        )
        .groupBy(utcDayBucket)
        .orderBy(asc(utcDayBucket)),
    );

    res.json({ activity });
  } catch (error) {
    logger.error('Error fetching user activity:', error);
    res.status(500).json({
      message: 'Error fetching user activity',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get post-specific insights
 * Shows views, likes, replies, reach, and engagement for a specific post
 */
/**
 * A post's reach (distinct signed-in feed viewers) covers this many trailing
 * days, the same cap as an account window's reach (`ACTIVITY_RAW_MAX_DAYS`).
 */
const POST_REACH_WINDOW_DAYS = ACTIVITY_RAW_MAX_DAYS;

export const getPostInsights = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const { postId } = req.params;

    /**
     * The post row is read on its OWN, ahead of the counts, because the
     * authorization decision below reaches Oxy's account graph over HTTP and a
     * transaction must never be held open across a network call —
     * {@link withStatisticsTimeout} arms a `statement_timeout` inside a real
     * transaction, so folding the refusal into it would pin a connection for
     * the length of somebody else's request. Two round trips on the happy path
     * is the price, and the second one is only reached by a caller already
     * proven entitled to the answer.
     */
    const post = await withStatisticsTimeout(async (tx) => {
      const [row] = await tx
        .select({
          id: posts.id,
          oxyUserId: posts.oxyUserId,
          createdAt: posts.createdAt,
          likesCount: posts.statsLikesCount,
          boostsCount: posts.statsRepostsCount,
          commentsCount: posts.statsCommentsCount,
          viewsCount: posts.statsViewsCount,
          sharesCount: posts.statsSharesCount,
        })
        .from(posts)
        .where(eq(posts.id, String(postId)))
        .limit(1);
      return row ?? null;
    });
    if (!post) {
      return res.status(404).json({ message: 'Post not found' });
    }

    // Same authority as editing or deleting it: the account that authored the
    // post, or somebody who currently operates that account. A channel post's
    // author is the channel, so the plain `oxyUserId === userId` test this
    // replaces refused its own writer.
    //
    // This route is read-only, which is exactly why it is gated the same way
    // rather than more loosely. A post's insights are the channel's private
    // engagement figures, and "who is allowed to read what this channel
    // published, and how it performed" is a membership question that stops
    // having a `yes` the moment somebody leaves — the same disclosure the
    // hydration ACL refuses on the queue itself. A cheaper test here would have
    // reopened it one endpoint over.
    //
    // The refusal keeps this route's own 403 rather than adopting the 404 the
    // write routes answer with. Nothing here is protecting the existence of the
    // post — the select already answered that, and it did so before this change
    // too.
    const refusal = await postManagementRefusal({
      post,
      callerId: userId,
      accountAccess: callerAccountAccess(req),
    });
    if (refusal) {
      return res.status(refusal.status === 404 ? 403 : refusal.status).json({
        message:
          refusal.status === 404
            ? 'You can only view insights for your own posts'
            : refusal.message,
      });
    }

    // Three `countDocuments` calls became ONE query with three `FILTER`
    // aggregates: the three predicates read the same table and the union of
    // them is the rows worth scanning at all. Every column here belongs to
    // `posts`, which IS in this statement's FROM, so the bare renderings are
    // correct — `qualified()` is for a correlated reference, and there is none.
    const related = await withStatisticsTimeout(async (tx) => {
      const [row] = await tx
        .select({
          replies: sql<number>`count(*) filter (where ${posts.parentPostId} = ${post.id})`.mapWith(
            Number,
          ),
          boosts: sql<number>`count(*) filter (where ${posts.repostOf} = ${post.id})`.mapWith(
            Number,
          ),
          quotes: sql<number>`count(*) filter (where ${posts.quoteOf} = ${post.id})`.mapWith(
            Number,
          ),
        })
        .from(posts)
        .where(
          or(
            eq(posts.parentPostId, post.id),
            eq(posts.repostOf, post.id),
            eq(posts.quoteOf, post.id),
          ),
        );
      // A bare aggregate with no `GROUP BY` always returns exactly one row, so
      // the zeroes come from Postgres rather than from a fallback here.
      return row;
    });

    // Distinct signed-in viewers who got the post in a feed over the last
    // `POST_REACH_WINDOW_DAYS`, from the feed telemetry. The author's own
    // impressions are recorded too and are excluded. One probe of
    // `feed_interactions_post_event_idx`; only the count leaves the query.
    const reachSince = new Date(Date.now() - POST_REACH_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const uniqueViewers = await withStatisticsTimeout(async (tx) => {
      const [row] = await tx
        .select({
          viewers: sql<number>`count(distinct ${feedInteractions.userId})`.mapWith(Number),
        })
        .from(feedInteractions)
        .where(
          and(
            eq(feedInteractions.postUri, post.id),
            eq(feedInteractions.event, 'impression'),
            gte(feedInteractions.createdAt, reachSince),
            post.oxyUserId ? ne(feedInteractions.userId, post.oxyUserId) : undefined,
          ),
        );
      return row?.viewers ?? 0;
    });

    // Calculate engagement metrics. The counters are `NOT NULL DEFAULT 0`
    // columns, so no fallback for missing stats is needed.
    const totalInteractions =
      post.likesCount + post.commentsCount + post.boostsCount + post.sharesCount;
    const engagementRate = post.viewsCount > 0 ? (totalInteractions / post.viewsCount) * 100 : 0;

    res.json({
      postId: post.id,
      createdAt: post.createdAt,
      stats: {
        views: post.viewsCount,
        likes: post.likesCount,
        replies: related.replies,
        boosts: related.boosts,
        quotes: related.quotes,
        shares: post.sharesCount,
      },
      engagement: {
        totalInteractions,
        engagementRate: parseFloat(engagementRate.toFixed(2)),
        // Distinct signed-in feed viewers over the telemetry kept (the last
        // `reachWindowDays`), excluding the author. `reach` used to mirror
        // `views`; it now carries the same measured number as `uniqueViewers`.
        reach: uniqueViewers,
        uniqueViewers,
        reachWindowDays: POST_REACH_WINDOW_DAYS,
      },
      breakdown: {
        likedBy: post.likesCount,
        hasReplies: related.replies > 0,
        hasBoosts: related.boosts > 0,
        hasQuotes: related.quotes > 0,
      },
    });
  } catch (error) {
    logger.error('Error fetching post insights:', error);
    res.status(500).json({
      message: 'Error fetching post insights',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Track post view
 * Increments view count when a user views a post
 */
export const trackPostView = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    const postId = req.params.postId as string;

    if (!postId) {
      return res.status(400).json({ message: 'Post ID is required' });
    }

    // A post the viewer may not read answers exactly as a missing one: its
    // count is not theirs to learn and their view is not one to record.
    if (!(await canRequestReadPost(req, postId))) {
      return res.status(404).json({ message: 'Post not found' });
    }

    // Deduplicate the view per (viewer, post) through the SAME canonical
    // feed-impression guard used by ranking (`recordDedupedView` → Redis
    // `SET NX EX viewseen:<post>:<viewer>`): only the FIRST view within the
    // window performs the `$inc` on `stats.viewsCount`; a duplicate view or an
    // ineligible/absent post is a no-op. This closes the previous
    // undeduplicated `$inc`-on-any-postId inflation path. An anonymous request
    // (no viewer id) cannot be deduped, so — matching `feedViewCounter`, which
    // requires a viewer id — it is never counted.
    // A counted view returns the post's new total on the increment's own round
    // trip, which is both the number this response owes the caller and proof the
    // post exists — so that path needs no read at all.
    const countedViewsCount = userId ? await recordDedupedView(postId, userId) : null;

    // Nothing was counted (anonymous, a duplicate inside the window, or a post
    // the eligibility filter rejects). Read the current count back for the
    // response; this also serves as the existence check, so a missing post still
    // returns 404.
    let viewsCount = countedViewsCount;
    if (viewsCount === null) {
      const [post] = await getDb()
        .select({ viewsCount: posts.statsViewsCount })
        .from(posts)
        .where(eq(posts.id, postId))
        .limit(1);
      if (!post) {
        return res.status(404).json({ message: 'Post not found' });
      }
      viewsCount = post.viewsCount;
    }

    // Best-effort preference learning — detached so it never adds latency to the
    // view response.
    if (userId) {
      void userPreferenceService
        .recordInteraction(userId, postId, 'view')
        .catch((error) => logger.warn('Failed to record view interaction:', error));
    }

    res.json({ success: true, viewsCount });
  } catch (error) {
    logger.error('Error tracking post view:', error);
    res.status(500).json({
      message: 'Error tracking post view',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Instance-wide totals: Oxy's registered-account count for this deployment and
 * the local public post split, the same figures `GET /nodeinfo/2.0` publishes.
 *
 * Read from the NodeInfo caches, never measured here, so a burst of callers
 * costs no query. `stale` and `computedAt` come through unchanged: when Oxy
 * serves its last good total while a refresh is pending, the caller is told so
 * rather than handed a number that looks fresh. Aggregates only, no account ids.
 *
 * Unknown is not zero, the rule `/nodeinfo/2.0` follows: a half that has never
 * been measured is `null`, and with neither half known the route answers 503.
 */
export const getPlatformStatistics = async (req: AuthRequest, res: Response) => {
  if (!req.user?.id) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  const [statsResult, usersResult] = await Promise.allSettled([
    nodeinfoStatisticsCached(),
    nodeinfoLocalUsersCached(),
  ]);
  const stats = statsResult.status === 'fulfilled' ? statsResult.value : null;
  const users = usersResult.status === 'fulfilled' ? usersResult.value : null;
  if (statsResult.status === 'rejected') {
    logger.warn('[statistics] platform post totals unavailable', {
      reason: statsResult.reason instanceof Error ? statsResult.reason.message : 'unknown',
    });
  }
  if (usersResult.status === 'rejected') {
    logger.warn('[statistics] platform user total unavailable', {
      reason: usersResult.reason instanceof Error ? usersResult.reason.message : 'unknown',
    });
  }
  if (!stats && !users) {
    return res.status(503).json({ message: 'Platform statistics are not available yet' });
  }

  res.json({
    localUsers: users
      ? {
          total: users.total,
          exact: users.exact,
          computedAt: users.computedAt,
          stale: users.stale,
        }
      : null,
    localPosts: stats ? stats.local.posts : null,
    localComments: stats ? stats.local.comments : null,
    measuredAt: stats ? new Date(stats.measuredAt).toISOString() : null,
  });
};

/** Default window of `/statistics/followers` when `?days` is absent. */
const DEFAULT_FOLLOWER_WINDOW_DAYS = 30;

function requestedFollowerDays(value: unknown): number {
  const parsed = queryInt(value);
  return parsed === undefined
    ? DEFAULT_FOLLOWER_WINDOW_DAYS
    : Math.min(FOLLOWER_HISTORY_MAX_DAYS, Math.max(1, parsed));
}

/**
 * Record the subject's own live count as today's point (which also keeps it on
 * the sweep's tracked list) and copy its pre-history snapshots in. Best effort: a
 * failed write costs today's point, never the read.
 */
async function recordOwnFollowerHistory(
  subjectId: string,
  live: FollowerCountSample | null,
  now: Date,
): Promise<void> {
  try {
    if (live) await recordFollowerSamples([live], now, { requested: true });
    await backfillFromSnapshots(subjectId);
  } catch (error) {
    logger.warn('Could not record follower history for the insights reader', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Daily follower history of the viewer, or of an account they operate when
 * `?accountId` names one, over the last `?days` UTC days (1-400, default 30,
 * today included).
 *
 * Oxy owns local follows and gives Mention counts only, so every figure here is
 * a COUNT sampled once or more per day (`account_follower_daily`): a point's
 * `change` is the NET change from the previous day's point (gains and losses are
 * not knowable), days nobody sampled are absent rather than zero, and history
 * starts when sampling of the account began (`history.since`). `currentFollowers`
 * is the live count. `remoteFollowersGained` is separate: accepted fediverse
 * follows first recorded inside the window.
 */
export const getFollowerChanges = async (req: AuthRequest, res: Response) => {
  try {
    const subject = await resolveStatisticsSubject(req);
    if (!subject.ok) {
      return res.status(subject.status).json({ message: subject.message });
    }
    const { subjectId } = subject;
    const days = requestedFollowerDays(req.query.days);
    const now = new Date();
    const endDay = utcDay(now);
    const startDay = shiftDay(endDay, -(days - 1));

    const summaries = await resolveUserSummaries([subjectId]);
    const live = sampleFromSummary(subjectId, summaries.get(subjectId));
    await recordOwnFollowerHistory(subjectId, live, now);

    const { stored, remoteFollowersGained } = await withStatisticsTimeout(async (tx) => ({
      stored: await readFollowerHistory(tx, subjectId, startDay),
      remoteFollowersGained: await countRemoteFollowersGained(
        tx,
        subjectId,
        new Date(`${startDay}T00:00:00.000Z`),
      ),
    }));
    const series = buildFollowerSeries(stored.points, startDay);
    const first = series[0];
    const last = series[series.length - 1];

    res.json({
      period: { startDate: startDay, endDate: endDay, days },
      currentFollowers: live?.followers ?? null,
      currentFollowing: live?.following ?? null,
      history: { available: stored.since !== null, since: stored.since },
      series,
      netChange: first && last && first !== last ? last.followers - first.followers : null,
      remoteFollowersGained,
    });
  } catch (error) {
    logger.error('Error fetching follower history:', error);
    res.status(500).json({
      message: 'Error fetching follower history',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get engagement ratios and performance metrics
 */
export const getEngagementRatios = async (req: AuthRequest, res: Response) => {
  try {
    // Same subject rule as `/statistics/user` — the two are read side by side on
    // one screen, so a viewer who may see the totals may see the ratios over them.
    const subject = await resolveStatisticsSubject(req);
    if (!subject.ok) {
      return res.status(subject.status).json({ message: subject.message });
    }

    const days = requestedStatsDays(req.query.days);
    const statistics = await queryUserStatistics(subject.subjectId, days);
    const totalViews = statistics.overview.totalViews;
    const totalInteractions = statistics.overview.totalInteractions;
    const totalLikes = statistics.interactions.likes;
    const totalReplies = statistics.interactions.replies;
    const totalReposts = statistics.interactions.boosts;
    const totalShares = statistics.interactions.shares;
    const totalPosts = statistics.overview.totalPosts;

    // Calculate various engagement ratios
    const engagementRate = totalViews > 0 ? (totalInteractions / totalViews) * 100 : 0;
    const likeRate = totalViews > 0 ? (totalLikes / totalViews) * 100 : 0;
    const replyRate = totalViews > 0 ? (totalReplies / totalViews) * 100 : 0;
    const repostRate = totalViews > 0 ? (totalReposts / totalViews) * 100 : 0;
    const shareRate = totalViews > 0 ? (totalShares / totalViews) * 100 : 0;

    // Calculate average per post
    const avgViewsPerPost = totalPosts > 0 ? totalViews / totalPosts : 0;
    const avgEngagementPerPost = totalPosts > 0 ? totalInteractions / totalPosts : 0;

    res.json({
      period: {
        ...statistics.period,
      },
      ratios: {
        engagementRate: parseFloat(engagementRate.toFixed(2)),
        likeRate: parseFloat(likeRate.toFixed(2)),
        replyRate: parseFloat(replyRate.toFixed(2)),
        boostRate: parseFloat(repostRate.toFixed(2)),
        shareRate: parseFloat(shareRate.toFixed(2)),
      },
      averages: {
        viewsPerPost: parseFloat(avgViewsPerPost.toFixed(2)),
        engagementPerPost: parseFloat(avgEngagementPerPost.toFixed(2)),
      },
      totals: {
        posts: totalPosts,
        views: totalViews,
        interactions: totalInteractions,
        likes: totalLikes,
        replies: totalReplies,
        boosts: totalReposts,
        shares: totalShares,
      },
    });
  } catch (error) {
    logger.error('Error fetching engagement ratios:', error);
    res.status(500).json({
      message: 'Error fetching engagement ratios',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};

/**
 * Get AI-generated weekly summary
 * Computes current vs previous week stats and generates a personalized insight through Oxy.
 *
 * VIEWER-ONLY, deliberately — it takes no `?accountId` while the two routes above
 * do. What it returns is not a number an account owns but a second-person
 * retrospective ("your week", "you posted less than last week") written in the
 * READER's account language, and the screen behind it renders the reader's own
 * avatar. Pointed at a shared account it would address one operator as though the
 * channel's week were theirs, in a voice the other operators never chose, and the
 * "personalized" framing would be a claim about a person the data cannot support
 * — a channel's posts are attributable to the ACCOUNT, never to whichever member
 * happens to be reading.
 *
 * So the recap stays a personal surface and the channel insights screen does not
 * offer it, rather than the route quietly answering for the caller while the
 * client believed it had asked about the channel. Giving a channel a recap of its
 * own means deciding whose voice it speaks in first; that is a product decision,
 * not a parameter.
 */
export const getWeeklySummary = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    // Write the summary in the viewer's PRIMARY account language. Oxy stores
    // account languages as BCP-47 locales (`es-ES`), primary first; the prompt
    // wants the base ISO 639-1 code (`es`). English is the fallback when the
    // account declares no language or the profile fetch fails.
    let language = DEFAULT_SUMMARY_LANGUAGE;
    try {
      const oxyUser = await getRuntimeOxyClient().users.get(userId);
      const primaryLocale = getPrimaryLanguage(oxyUser);
      const baseLanguage = primaryLocale ? getBaseLanguage(primaryLocale) : '';
      if (baseLanguage) {
        language = baseLanguage;
      }
    } catch (error) {
      logger.warn(
        '[statistics] Failed to resolve viewer language for the weekly summary; using English',
        {
          userId,
          reason: error instanceof Error ? error.message : 'unknown',
        },
      );
    }

    const { startDate } = getDateRange(14);
    const now = new Date();

    const postRows = await withStatisticsTimeout((tx) =>
      tx
        .select({
          createdAt: posts.createdAt,
          type: posts.type,
          views: posts.statsViewsCount,
          likes: posts.statsLikesCount,
          replies: posts.statsCommentsCount,
          boosts: posts.statsRepostsCount,
          primaryBody,
        })
        .from(posts)
        .innerJoin(postAuthorships, eq(postAuthorships.postId, posts.id))
        .where(ownedPostsCreatedBetween(userId, startDate, now)),
    );

    // Split into current week (last 7 days) and previous week (days 8-14)
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const currentWeekPosts = postRows.filter((p) => p.createdAt >= sevenDaysAgo);
    const previousWeekPosts = postRows.filter((p) => p.createdAt < sevenDaysAgo);

    const computeStats = (postList: typeof postRows) => {
      const totalPosts = postList.length;
      const totalViews = postList.reduce((sum, p) => sum + p.views, 0);
      const likes = postList.reduce((sum, p) => sum + p.likes, 0);
      const replies = postList.reduce((sum, p) => sum + p.replies, 0);
      const reposts = postList.reduce((sum, p) => sum + p.boosts, 0);
      const totalInteractions = likes + replies + reposts;
      const engagementRate = totalViews > 0 ? (totalInteractions / totalViews) * 100 : 0;
      return {
        totalPosts,
        totalViews,
        totalInteractions,
        engagementRate,
        likes,
        replies,
        boosts: reposts,
      };
    };

    const current = computeStats(currentWeekPosts);
    const previous = computeStats(previousWeekPosts);

    const delta = (cur: number, prev: number): string => {
      if (prev === 0) return cur > 0 ? '+100' : '0';
      return (((cur - prev) / prev) * 100).toFixed(0);
    };

    // Skip AI call if the user had no activity in either week — nothing meaningful to summarize
    if (current.totalPosts === 0 && previous.totalPosts === 0) {
      return res.json({ summary: null });
    }

    // Determine which post type performed best this week
    const postTypeMap: Record<string, number> = {};
    for (const p of currentWeekPosts) {
      const type = p.type || 'text';
      postTypeMap[type] = (postTypeMap[type] || 0) + 1;
    }
    const topPostType = Object.entries(postTypeMap).sort((a, b) => b[1] - a[1])[0];

    // Find the user's strongest interaction type this week
    const interactionRanking = [
      { type: 'likes', count: current.likes },
      { type: 'replies', count: current.replies },
      { type: 'boosts', count: current.boosts },
    ].sort((a, b) => b.count - a.count);
    const strongestInteraction = interactionRanking[0];
    const weakestInteraction = interactionRanking[interactionRanking.length - 1];

    // Format the week's date range for context
    const weekStart = new Date(sevenDaysAgo);
    const weekEnd = new Date();
    const formatDate = (d: Date) =>
      d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const dateRange = `${formatDate(weekStart)} - ${formatDate(weekEnd)}`;

    const lines = [
      `Period: ${dateRange}.`,
      `This week: ${current.totalPosts} posts, ${current.totalViews} views, ${current.totalInteractions} interactions (${current.likes} likes, ${current.replies} replies, ${current.boosts} boosts), ${current.engagementRate.toFixed(1)}% engagement.`,
      `Previous week: ${previous.totalPosts} posts, ${previous.totalViews} views, ${previous.totalInteractions} interactions (${previous.likes} likes, ${previous.replies} replies, ${previous.boosts} boosts), ${previous.engagementRate.toFixed(1)}% engagement.`,
      `Week-over-week: views ${delta(current.totalViews, previous.totalViews)}%, interactions ${delta(current.totalInteractions, previous.totalInteractions)}%, posts ${delta(current.totalPosts, previous.totalPosts)}%.`,
    ];
    if (topPostType) {
      lines.push(`Most used post type this week: ${topPostType[0]} (${topPostType[1]} posts).`);
    }
    if (strongestInteraction.count > 0) {
      lines.push(
        `Strongest interaction: ${strongestInteraction.type} (${strongestInteraction.count}). Weakest: ${weakestInteraction.type} (${weakestInteraction.count}).`,
      );
    }

    // Find the best-performing post this week by total engagement
    const bestPost = currentWeekPosts
      .map((p) => ({
        engagement: p.likes + p.replies + p.boosts,
        views: p.views,
        type: p.type || 'text',
        // The primary rendition — an analytics snippet shows the author's own words.
        contentSnippet: (p.primaryBody ?? '').slice(0, 80),
      }))
      .sort((a, b) => b.engagement - a.engagement)[0];

    if (bestPost && bestPost.engagement > 0) {
      lines.push(
        `Best post this week: ${bestPost.type} post with ${bestPost.views} views and ${bestPost.engagement} interactions${bestPost.contentSnippet ? ` — "${bestPost.contentSnippet}${bestPost.contentSnippet.length >= 80 ? '...' : ''}"` : ''}.`,
      );
    }

    // Find the most active day this week
    const dayActivity = new Map<string, number>();
    for (const p of currentWeekPosts) {
      const day = p.createdAt.toLocaleDateString('en-US', { weekday: 'long' });
      dayActivity.set(day, (dayActivity.get(day) || 0) + 1);
    }
    const mostActiveDay = [...dayActivity.entries()].sort((a, b) => b[1] - a[1])[0];
    if (mostActiveDay) {
      lines.push(`Most active day: ${mostActiveDay[0]} (${mostActiveDay[1]} posts).`);
    }

    const userMessage = lines.join('\n');

    try {
      const summary = await inferenceChat(
        [
          {
            role: 'system',
            content: [
              'You write weekly performance summaries for Mention, a social media platform.',
              'You are speaking directly to the user about their personal stats for the given date range vs the previous week.',
              'Write exactly 2-3 sentences.',
              'First sentence: a concrete observation about their week — reference actual numbers and what changed.',
              'Second sentence: one specific, actionable growth tip based on what the data shows.',
              'Your growth tips should be based on how social media algorithms work:',
              '- Posts that get early replies and boosts get boosted by the algorithm, so encourage conversation-starting content.',
              '- Posting consistently (even 1 post/day) signals activity and improves reach over time.',
              '- Engagement rate matters more than raw views — a smaller audience that interacts is better than passive viewers.',
              '- If replies are low, suggest ending posts with questions or hot takes to spark discussion.',
              '- If boosts are low, suggest sharing insights, tips, or relatable content that people want to share.',
              '- If views are high but interactions are low, the content reaches people but does not resonate — suggest trying different formats or more personal/opinionated posts.',
              '- Mixing post types (text, images, polls) keeps the audience engaged.',
              'Pick the ONE most relevant tip for this user based on their specific data. Do not list multiple tips.',
              'Optional third sentence only for notable milestones or patterns.',
              'Tone: conversational and direct — like a smart friend reviewing your stats. No corporate speak, no motivational quotes, no exclamation marks, no emojis, no bullet points, no markdown.',
              'Address the user as "you" / "your". Never say "the user".',
              'If this week had zero posts, gently encourage posting again without guilt.',
              `Write the entire summary in the language with code "${language}". If you don't recognize the code, use English.`,
              'Return ONLY the summary text.',
            ].join(' '),
          },
          { role: 'user', content: userMessage },
        ],
        {
          feature: 'weekly-statistics-summary',
          delegatedUserId: userId,
          temperature: 0.7,
          maxTokens: 200,
        },
      );

      return res.json({ summary });
    } catch (aiError) {
      logger.warn('Oxy inference summary generation failed:', aiError);
      return res.json({ summary: null });
    }
  } catch (error) {
    logger.error('Error generating weekly summary:', error);
    res.status(500).json({
      message: 'Error generating weekly summary',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};
