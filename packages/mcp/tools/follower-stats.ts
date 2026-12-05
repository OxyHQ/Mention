import { z } from 'zod/v4';
import { api, formatApiError } from '../lib/api-client.js';
import { withAuthGuard } from '../lib/auth-guard.js';
import type { MentionToolRegistrar } from '../lib/tool-registry.js';

/** `GET /statistics/followers` as the API answers it. */
export interface FollowerStatsResponse {
  period: { startDate: string; endDate: string; days: number };
  currentFollowers: number | null;
  currentFollowing: number | null;
  history: { available: boolean; since: string | null };
  series: Array<{
    date: string;
    followers: number;
    change: number | null;
    source: 'sample' | 'snapshot';
  }>;
  netChange: number | null;
  remoteFollowersGained: number;
}

export const FOLLOWER_SEMANTICS =
  'Follower counts are sampled at least daily (UTC); history starts when sampling of the account began, and days without a sample are absent, never zero. A day’s change is the NET change from the previous day (gains and losses are not knowable). Timestamps of local follows are not available. remoteFollowersGained counts fediverse followers first recorded in the window and still accepted.';

function formatFollowerStats(stats: FollowerStatsResponse): string {
  const lines = [
    `Followers of the active account, ${stats.period.startDate} to ${stats.period.endDate} (${stats.period.days} days, UTC):`,
    `Current followers: ${stats.currentFollowers ?? 'not available right now'}`,
  ];
  if (stats.currentFollowing !== null) lines.push(`Following: ${stats.currentFollowing}`);
  if (!stats.history.available) {
    lines.push('No follower history yet: sampling of this account starts now.');
  } else {
    lines.push(`History available since ${stats.history.since}.`);
    if (stats.netChange !== null) {
      lines.push(
        `Net change across the sampled days in the window: ${stats.netChange >= 0 ? '+' : ''}${stats.netChange}`,
      );
    }
  }
  lines.push(`Remote (fediverse) followers gained in the window: ${stats.remoteFollowersGained}`);
  if (stats.series.length > 0) {
    lines.push('', 'Daily (UTC):');
    for (const point of stats.series) {
      const change =
        point.change === null ? '' : ` (${point.change >= 0 ? '+' : ''}${point.change})`;
      const label = point.source === 'snapshot' ? ' [from earlier snapshot]' : '';
      lines.push(`${point.date}: ${point.followers}${change}${label}`);
    }
  }
  lines.push('', FOLLOWER_SEMANTICS);
  return lines.join('\n');
}

export function registerFollowerStatsTools(server: MentionToolRegistrar): void {
  server.tool(
    'get-follower-stats',
    `Daily follower history of the active account over a trailing window: the live follower count, one point per sampled UTC day with its net change, and remote followers gained. ${FOLLOWER_SEMANTICS}`,
    {
      days: z
        .number()
        .int()
        .min(1)
        .max(400)
        .optional()
        .describe('Trailing window in UTC days including today, 1-400 (default 30)'),
    },
    withAuthGuard(async ({ days }) => {
      try {
        const stats = await api.get<FollowerStatsResponse>('/statistics/followers', { days });
        return {
          content: [{ type: 'text' as const, text: formatFollowerStats(stats) }],
          structuredContent: { ...stats },
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );
}
