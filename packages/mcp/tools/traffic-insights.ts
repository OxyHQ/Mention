import { z } from 'zod/v4';
import type { TrafficInsightsResponse } from '@mention/shared-types';
import { api, formatApiError } from '../lib/api-client.js';
import { withAuthGuard } from '../lib/auth-guard.js';
import type { MentionToolRegistrar } from '../lib/tool-registry.js';

/**
 * Anonymous traffic counters for the ACTIVE account (OxyHQ/Mention#2371): visits
 * to its profile and clicks on links in its posts. Read-only, counts only; the
 * API takes the account from the token, so the tool takes no account id.
 */

export const TRAFFIC_SEMANTICS =
  'Counts are anonymous daily totals: no visitor is ever identified or listed. They come only from devices whose owner opted in to anonymous usage statistics (the setting is off by default), so they undercount real traffic, and they start at the deploy that introduced them. One device or account counts at most once per profile, post or link target per UTC day. Days are UTC; history is kept 13 months.';

function formatTrafficInsights(insights: TrafficInsightsResponse): string {
  const { period, totals, dailyProfileVisits, topPosts } = insights;
  const lines = [
    `Traffic for ${period.startDay} to ${period.endDay} (${period.days} days, UTC):`,
    `Profile visits: ${totals.profileVisits}`,
    `Link clicks on your posts: ${totals.linkClicks}`,
    `Profile visits started from your posts: ${totals.profileVisitsFromPosts}`,
  ];
  const activeDays = dailyProfileVisits.filter((row) => row.visits > 0);
  if (activeDays.length > 0) {
    lines.push('', 'Profile visits by day (days with none omitted):');
    for (const row of activeDays) lines.push(`${row.day}: ${row.visits}`);
  }
  if (topPosts.length > 0) {
    lines.push('', 'Top posts:');
    topPosts.forEach((post, i) => {
      lines.push(
        `${i + 1}. id: ${post.postId} · ${post.linkClicks} link clicks · ${post.profileVisits} profile visits`,
      );
    });
  }
  lines.push('', TRAFFIC_SEMANTICS);
  return lines.join('\n');
}

export function registerTrafficInsightsTools(server: MentionToolRegistrar): void {
  server.tool(
    'get-traffic-insights',
    `Profile visits per day and link clicks / profile visits per post for the active account over a trailing window. ${TRAFFIC_SEMANTICS}`,
    {
      days: z
        .number()
        .int()
        .min(1)
        .max(400)
        .optional()
        .describe('Trailing window in UTC days, 1-400 (default 30)'),
    },
    withAuthGuard(async ({ days }) => {
      try {
        const insights = await api.get<TrafficInsightsResponse>('/statistics/traffic', { days });
        return {
          content: [{ type: 'text' as const, text: formatTrafficInsights(insights) }],
          structuredContent: { ...insights, semantics: TRAFFIC_SEMANTICS },
        };
      } catch (error) {
        return {
          content: [{ type: 'text' as const, text: formatApiError(error) }],
          isError: true,
        };
      }
    }),
  );
}
