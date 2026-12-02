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

type Nullable<T> = { [K in keyof T]: T[K] | null };

/** `GET /statistics/user/activity` as the API answers it. */
export interface AccountActivityResponse {
  period: { startDate: string; endDate: string; days: number; timezone: 'UTC' };
  /** `events`: raw rows (windows up to 30 days). `daily-summaries`: the daily rollup. Absent from an older API. */
  source?: 'events' | 'daily-summaries';
  /** How much of the window the figures cover. Absent from an older API (always complete). */
  coverage?: { since: string | null; daysCovered: number; complete: boolean };
  /** `reach` / `uniqueViewers` are null past {@link ACTIVITY_REACH_MAX_DAYS} days. */
  totals: Omit<TelemetryCounts, 'reach'> &
    EngagementCounts & { reach: number | null; uniqueViewers: number | null };
  previous: { startDate: string; endDate: string } & Nullable<TelemetryCounts> &
    Nullable<EngagementCounts>;
  daily: Array<TelemetryCounts & Omit<EngagementCounts, 'interactions'> & { date: string }>;
}

/** Daily summaries are kept 13 months (400 days), so no window may be longer. */
export const ACTIVITY_MAX_DAYS = 400;
/** Windows up to this long are read from the raw rows and carry a reach total. */
export const ACTIVITY_REACH_MAX_DAYS = 30;

export const ACTIVITY_SEMANTICS =
  'Impressions, views, reach and post opens are feed telemetry from signed-in viewers: they exclude the author, and anonymous and direct-link views are not counted. impressions = every feed impression event; views = impressions deduped to one per viewer, post and UTC day; reach (= uniqueViewers) = distinct signed-in viewers; postOpens = posts opened from a feed. Likes (made on Mention, net of unlikes), reposts, replies and quotes are counted by the date they happened, on any of the account’s posts (old ones too), excluding the account’s own. Days are UTC; the window is the last `days` UTC days including today, max 400. Up to 30 days the figures come from the raw events and reach is the window’s distinct viewers. Longer windows come from daily summaries kept 13 months: reach has no window total (null; each day keeps its own), days not summarised are left out of the daily series (never shown as zero), and coverage says how much of the window is there. Summaries start when the account first asks for a window over 30 days, covering the ~88 days of raw telemetry still kept, and continue while it keeps asking at least every 30 days. previous is the same length immediately before; a field is null when it cannot be measured.';

function ok(text: string, structuredContent: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text }], structuredContent };
}

function day(iso: string): string {
  return iso.slice(0, 10);
}

function change(current: number | null, previous: number | null): string {
  if (current === null || previous === null) return '';
  const delta = current - previous;
  return ` (${delta >= 0 ? '+' : ''}${delta} vs previous ${previous})`;
}

function coverageLine(activity: AccountActivityResponse): string | null {
  const { coverage, period } = activity;
  if (!coverage || coverage.complete) return null;
  return coverage.daysCovered === 0
    ? 'Coverage: no daily summaries in this window yet (they start with your first request for a window over 30 days).'
    : `Coverage: ${coverage.daysCovered} of ${period.days} days measured${coverage.since ? `, summaries since ${coverage.since}` : ''}; totals cover only those days.`;
}

export function formatAccountActivity(activity: AccountActivityResponse): string {
  const { period, totals, previous, daily } = activity;
  const coverage = coverageLine(activity);
  const lines = [
    `Activity on your posts ${day(period.startDate)} to ${day(period.endDate)} (${period.days} UTC days, by event date):`,
    ...(coverage ? [coverage] : []),
    `Impressions: ${totals.impressions}${change(totals.impressions, previous.impressions)}`,
    `Views (one per viewer, post and day): ${totals.views}${change(totals.views, previous.views)}`,
    totals.reach === null
      ? `Reach: no window total past ${ACTIVITY_REACH_MAX_DAYS} days (distinct viewers do not add up across days; see the daily series)`
      : `Reach (distinct signed-in viewers): ${totals.reach}${change(totals.reach, previous.reach)}`,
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
        .describe('Trailing window in UTC days including today, 1-400 (default 30)'),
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
