import { z } from 'zod/v4';
import { api, formatApiError } from '../lib/api-client.js';
import { withAuthGuard } from '../lib/auth-guard.js';
import type { MentionToolRegistrar } from '../lib/tool-registry.js';

/**
 * Event-window analytics for the ACTIVE account: what happened to its posts
 * inside a window, dated by when it happened. The API resolves the account from
 * the token (`switch-account` picks it), so no tool takes an account id.
 */

interface TelemetryCounts {
  impressions: number;
  views: number;
  reach: number;
  postOpens: number;
}

interface EngagementCounts {
  likes: number;
  reposts: number;
  replies: number;
  quotes: number;
  interactions: number;
}

/** `GET /statistics/user/activity` as the API answers it. */
export interface AccountActivityResponse {
  period: { startDate: string; endDate: string; days: number; timezone: 'UTC' };
  totals: TelemetryCounts & EngagementCounts & { uniqueViewers: number };
  previous: {
    startDate: string;
    endDate: string;
    impressions: number | null;
    views: number | null;
    reach: number | null;
    postOpens: number | null;
  } & EngagementCounts;
  daily: Array<TelemetryCounts & Omit<EngagementCounts, 'interactions'> & { date: string }>;
}

/** Raw feed telemetry is kept 90 days, so no window may be longer. */
export const ACTIVITY_MAX_DAYS = 90;

export const ACTIVITY_SEMANTICS =
  'Impressions, views, reach and post opens are feed telemetry from signed-in viewers: they exclude the author, and anonymous and direct-link views are not counted. Window max 90 days (telemetry is kept 90 days). impressions = every feed impression event; views = impressions deduped to one per viewer, post and UTC day; reach (= uniqueViewers) = distinct signed-in viewers; postOpens = posts opened from a feed. Likes (made on Mention, net of unlikes), reposts, replies and quotes are counted by the date they happened, on any of the account’s posts (old ones too), excluding the account’s own. Days are UTC; the window is the last `days` UTC days including today. previous is the same length immediately before; its telemetry fields are null when it would reach past the 90 days kept.';

function ok(text: string, structuredContent: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text }], structuredContent };
}

function day(iso: string): string {
  return iso.slice(0, 10);
}

function change(current: number, previous: number | null): string {
  if (previous === null) return '';
  const delta = current - previous;
  return ` (${delta >= 0 ? '+' : ''}${delta} vs previous ${previous})`;
}

export function formatAccountActivity(activity: AccountActivityResponse): string {
  const { period, totals, previous, daily } = activity;
  const lines = [
    `Activity on your posts ${day(period.startDate)} to ${day(period.endDate)} (${period.days} UTC days, by event date):`,
    `Impressions: ${totals.impressions}${change(totals.impressions, previous.impressions)}`,
    `Views (one per viewer, post and day): ${totals.views}${change(totals.views, previous.views)}`,
    `Reach (distinct signed-in viewers): ${totals.reach}${change(totals.reach, previous.reach)}`,
    `Post opens: ${totals.postOpens}${change(totals.postOpens, previous.postOpens)}`,
    `Received: ${totals.likes} likes, ${totals.reposts} reposts, ${totals.replies} replies, ${totals.quotes} quotes = ${totals.interactions} interactions${change(totals.interactions, previous.interactions)}`,
  ];
  const active = daily.filter(
    (row) =>
      row.impressions + row.postOpens + row.likes + row.reposts + row.replies + row.quotes > 0,
  );
  if (active.length > 0) {
    lines.push('', 'Daily (UTC; days with no activity omitted):');
    for (const row of active) {
      lines.push(
        `${row.date}: ${row.impressions} impressions, ${row.reach} viewers, ${row.postOpens} opens, ${row.likes} likes, ${row.reposts} reposts, ${row.replies} replies, ${row.quotes} quotes`,
      );
    }
  }
  lines.push('', ACTIVITY_SEMANTICS);
  return lines.join('\n');
}

export function registerInsightsActivityTools(server: MentionToolRegistrar): void {
  server.tool(
    'get-account-activity',
    `What happened to the active account’s posts over a trailing window of UTC days, by event date: impressions, deduped views, reach (distinct viewers), post opens, and likes, reposts, replies and quotes received, with a daily series and the previous period for comparison. Counts only; never viewer identities. ${ACTIVITY_SEMANTICS}`,
    {
      days: z
        .number()
        .int()
        .min(1)
        .max(ACTIVITY_MAX_DAYS)
        .optional()
        .describe('Trailing window in UTC days including today, 1-90 (default 30)'),
    },
    withAuthGuard(async ({ days }) => {
      try {
        const activity = await api.get<AccountActivityResponse>('/statistics/user/activity', {
          days,
        });
        return ok(formatAccountActivity(activity), { ...activity });
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );
}
