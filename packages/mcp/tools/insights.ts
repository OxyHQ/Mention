import { z } from 'zod/v4';
import { api, formatApiError } from '../lib/api-client.js';
import { withAuthGuard } from '../lib/auth-guard.js';
import type { MentionToolRegistrar } from '../lib/tool-registry.js';
import { ACTIVITY_REACH_MAX_DAYS, type AccountActivityResponse } from './insights-activity.js';

/**
 * Read-only analytics for the ACTIVE account (the one `switch-account` selected;
 * the API resolves it from the token, so no tool here takes an account id) and
 * instance-wide totals. Every figure is the API's; nothing is estimated here.
 */

/** `GET /statistics/user` as the API answers it. */
export interface UserStatisticsResponse {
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
    createdAt: string;
    snippet?: string | null;
  }>;
  postsByType: Record<string, number>;
}

/** `GET /statistics/post/:postId` as the API answers it. */
export interface PostInsightsResponse {
  postId: string;
  createdAt: string;
  stats: {
    views: number;
    likes: number;
    replies: number;
    boosts: number;
    quotes: number;
    shares: number;
  };
  engagement: {
    totalInteractions: number;
    engagementRate: number;
    reach?: number;
    /** Distinct signed-in feed viewers over the telemetry kept; null from an older API. */
    uniqueViewers?: number | null;
    reachWindowDays?: number;
  };
}

/** `GET /statistics/platform` as the API answers it. */
export interface PlatformStatisticsResponse {
  localUsers: { total: number; exact: boolean; computedAt: string; stale: boolean } | null;
  localPosts: number | null;
  localComments: number | null;
  measuredAt: string | null;
}

const METRIC_SEMANTICS =
  'Impressions are feed views counted once per viewer per post per 24 h. The window selects posts CREATED in it; their counts are lifetime totals, not events that happened in the window. Reach is different: distinct signed-in viewers who got ANY of the account’s posts in a feed during the window (feed impressions by signed-in viewers; excludes the author; anonymous and direct-link views are not counted); it is null for windows over 30 days. get-account-activity reports every figure by event date.';

const daysSchema = z
  .number()
  .int()
  .min(1)
  .max(366)
  .optional()
  .describe('Trailing window in days, 1-366 (default 30)');

function ok(text: string, structuredContent: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text }], structuredContent };
}

function failure(error: unknown) {
  return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
}

function day(iso: string): string {
  return iso.slice(0, 10);
}

export function accountInsights(stats: UserStatisticsResponse, reach: number | null = null) {
  return {
    period: stats.period,
    overview: {
      posts: stats.overview.totalPosts,
      impressions: stats.overview.totalViews,
      interactions: stats.overview.totalInteractions,
      engagementRate: stats.overview.engagementRate,
      averageInteractionsPerPost: stats.overview.averageEngagementPerPost,
      reach,
    },
    interactions: stats.interactions,
    dailyBreakdown: stats.dailyBreakdown.map(({ date, views, ...rest }) => ({
      date,
      impressions: views,
      ...rest,
    })),
    postsByType: stats.postsByType,
  };
}

function formatAccountInsights(insights: ReturnType<typeof accountInsights>): string {
  const { period, overview, interactions, dailyBreakdown, postsByType } = insights;
  const lines = [
    `Insights for posts created ${day(period.startDate)} to ${day(period.endDate)} (${period.days} days):`,
    `Posts: ${overview.posts}`,
    `Impressions: ${overview.impressions}`,
    `Interactions: ${overview.interactions} (${interactions.likes} likes, ${interactions.replies} replies, ${interactions.boosts} reposts, ${interactions.shares} shares)`,
    `Engagement rate: ${overview.engagementRate}% of impressions`,
    `Average interactions per post: ${overview.averageInteractionsPerPost}`,
    overview.reach === null
      ? `Reach: not available for windows over ${ACTIVITY_REACH_MAX_DAYS} days`
      : `Reach (distinct signed-in feed viewers of any of your posts in the window): ${overview.reach}`,
  ];
  const types = Object.entries(postsByType);
  if (types.length > 0) {
    lines.push(`Posts by type: ${types.map(([type, n]) => `${type} ${n}`).join(', ')}`);
  }
  if (dailyBreakdown.length > 0) {
    lines.push('', 'Daily (UTC, by the day a post was created):');
    for (const row of dailyBreakdown) {
      lines.push(`${row.date}: ${row.impressions} impressions, ${row.interactions} interactions`);
    }
  }
  lines.push('', METRIC_SEMANTICS);
  return lines.join('\n');
}

export function topPosts(stats: UserStatisticsResponse, limit: number) {
  return stats.topPosts.slice(0, limit).map((post) => ({
    postId: post.postId,
    snippet: post.snippet ?? null,
    views: post.views,
    likes: post.likes,
    replies: post.replies,
    boosts: post.boosts,
    engagement: post.engagement,
    createdAt: post.createdAt,
  }));
}

function formatTopPosts(
  posts: ReturnType<typeof topPosts>,
  period: UserStatisticsResponse['period'],
  sort: 'engagement' | 'views',
): string {
  if (posts.length === 0) {
    return `No posts created in the last ${period.days} days.`;
  }
  const lines = posts.map(
    (post, i) =>
      `${i + 1}. ${post.snippet ? `"${post.snippet}"` : '(no text)'}\n   ${post.views} impressions · ${post.likes} likes · ${post.replies} replies · ${post.boosts} reposts · created ${day(post.createdAt)} · id: ${post.postId}`,
  );
  return `Top ${posts.length} posts by ${sort} among posts created in the last ${period.days} days:\n\n${lines.join('\n')}`;
}

export function postInsights(response: PostInsightsResponse) {
  const uniqueViewers =
    typeof response.engagement.uniqueViewers === 'number'
      ? response.engagement.uniqueViewers
      : null;
  return {
    postId: response.postId,
    createdAt: response.createdAt,
    impressions: response.stats.views,
    likes: response.stats.likes,
    replies: response.stats.replies,
    reposts: response.stats.boosts,
    quotes: response.stats.quotes,
    shares: response.stats.shares,
    interactions: response.engagement.totalInteractions,
    engagementRate: response.engagement.engagementRate,
    // An API from before distinct viewers were measured answers
    // `uniqueViewers: null` with a `reach` that mirrored the view counter; that
    // mirror is not passed on as if it were a second measurement.
    reach: uniqueViewers,
    uniqueViewers,
    reachWindowDays: uniqueViewers === null ? null : (response.engagement.reachWindowDays ?? null),
  };
}

function formatPostInsights(insights: ReturnType<typeof postInsights>): string {
  return [
    `Post ${insights.postId} (created ${day(insights.createdAt)}):`,
    `Impressions: ${insights.impressions}`,
    `Likes: ${insights.likes} · Replies: ${insights.replies} · Reposts: ${insights.reposts} · Quotes: ${insights.quotes} · Shares: ${insights.shares}`,
    `Interactions: ${insights.interactions} (${insights.engagementRate}% of impressions)`,
    insights.uniqueViewers === null
      ? 'Unique viewers: not measured'
      : `Unique viewers: ${insights.uniqueViewers} (distinct signed-in feed viewers, last ${insights.reachWindowDays ?? 30} days, excluding the author; anonymous and direct-link views are not counted)`,
  ].join('\n');
}

function formatPlatformStats(stats: PlatformStatisticsResponse): string {
  const lines = ['Mention platform totals:'];
  if (stats.localUsers) {
    const { total, exact, computedAt, stale } = stats.localUsers;
    lines.push(
      `Local users: ${total}${exact ? '' : ' (approximate)'} — counted by Oxy at ${computedAt}${stale ? '; STALE: Oxy is serving its last good count while a refresh is pending' : ''}`,
    );
  } else {
    lines.push('Local users: not available right now');
  }
  if (stats.localPosts !== null && stats.localComments !== null) {
    lines.push(
      `Local public posts: ${stats.localPosts}, replies: ${stats.localComments} (estimated, measured ${stats.measuredAt})`,
    );
  } else {
    lines.push('Local posts: not available right now');
  }
  return lines.join('\n');
}

export function registerInsightsTools(server: MentionToolRegistrar): void {
  server.tool(
    'get-account-insights',
    `Analytics for the active account over a trailing window: posts, impressions, interactions, engagement rate, a daily series and posts by type. ${METRIC_SEMANTICS}`,
    { days: daysSchema },
    withAuthGuard(async ({ days }) => {
      try {
        // Reach is an event-window figure, read from the activity route for the
        // windows it has a distinct-viewer total for.
        const [stats, activity] = await Promise.all([
          api.get<UserStatisticsResponse>('/statistics/user', { days }),
          (days ?? 30) <= ACTIVITY_REACH_MAX_DAYS
            ? // Reach is an extra: an API that cannot answer it (an older
              // deploy, a timeout) leaves it null rather than failing the tool.
              api
                .get<AccountActivityResponse>('/statistics/user/activity', { days })
                .catch(() => null)
            : Promise.resolve(null),
        ]);
        const insights = accountInsights(stats, activity?.totals.reach ?? null);
        return ok(formatAccountInsights(insights), insights);
      } catch (error) {
        return failure(error);
      }
    }),
  );

  server.tool(
    'get-top-posts',
    'The active account’s best posts among those created in a trailing window, with a text snippet, impressions, likes, replies and reposts. Ranked by interactions unless sort is views. Counts are lifetime totals of each post.',
    {
      days: daysSchema,
      limit: z
        .number()
        .int()
        .min(1)
        .max(10)
        .optional()
        .describe('How many posts, 1-10 (default 10)'),
      sort: z
        .enum(['engagement', 'views'])
        .optional()
        .describe('Rank by interactions (default) or by impressions'),
    },
    withAuthGuard(async ({ days, limit, sort }) => {
      try {
        const order = sort ?? 'engagement';
        const stats = await api.get<UserStatisticsResponse>('/statistics/user', {
          days,
          sort: order === 'views' ? 'views' : undefined,
        });
        const posts = topPosts(stats, limit ?? 10);
        return ok(formatTopPosts(posts, stats.period, order), {
          period: stats.period,
          sort: order,
          posts,
        });
      } catch (error) {
        return failure(error);
      }
    }),
  );

  server.tool(
    'get-post-insights',
    'Lifetime analytics for one post the active account owns or operates: impressions, likes, replies, reposts, quotes, shares and engagement rate, plus reach (= uniqueViewers): feed impressions by signed-in viewers, counted as distinct viewers over the last 30 days (reachWindowDays); excludes the author; anonymous and direct-link views are not counted.',
    { postId: z.string().min(1).describe('The post id') },
    withAuthGuard(async ({ postId }) => {
      try {
        const response = await api.get<PostInsightsResponse>(
          `/statistics/post/${encodeURIComponent(postId)}`,
        );
        const insights = postInsights(response);
        return ok(formatPostInsights(insights), insights);
      } catch (error) {
        return failure(error);
      }
    }),
  );

  server.tool(
    'get-platform-stats',
    'Instance-wide Mention totals, the same figures NodeInfo publishes: local users (Oxy’s registered-account count with computedAt and a stale flag) and local public posts and replies. Aggregates only; not scoped to the active account.',
    {},
    withAuthGuard(async () => {
      try {
        const stats = await api.get<PlatformStatisticsResponse>('/statistics/platform');
        return ok(formatPlatformStats(stats), { ...stats });
      } catch (error) {
        return failure(error);
      }
    }),
  );
}
