/**
 * `GET /statistics/user/activity`: what HAPPENED to the account's posts inside a
 * window, by the date it happened.
 *
 * `GET /statistics/user` answers a different question — the lifetime counters
 * of the posts CREATED in a window — and stays as it is for its consumers. Here
 * every number is an event dated inside the window, on ANY of the account's
 * posts, old ones included:
 *
 *  - impressions, deduped views, reach and post opens come from
 *    `feed_interactions`, the feed telemetry, which is kept for 90 days
 *    (`db/expiry.ts`). That is why the window is capped at 90 days, and why the
 *    previous-period telemetry is null once it would start before the oldest
 *    row still kept. Only signed-in viewers send telemetry, so anonymous and
 *    direct-link views are not in it.
 *  - likes, reposts, replies and quotes come from the rows that record them, by
 *    their `created_at`. Likes count only votes made on Mention
 *    (`provenance IS NULL`); a removed like deletes its row, so the count is net.
 *
 * The account's own actions are excluded everywhere: the tracker writes the
 * author's impressions before its self-view guard, and liking or replying to
 * your own post is not reception.
 *
 * Only counts leave this module. No viewer identity is selected into the
 * response, and no list of viewers is built.
 */

import type { Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { REPOST_TYPE_VALUES } from '@mention/shared-types';
import { sql, type SQLWrapper } from 'drizzle-orm';
import { FEED_INTERACTION_RETENTION_DAYS, feedInteractions } from '../db/schema/feeds';
import { likes } from '../db/schema/engagement';
import { posts } from '../db/schema/posts';
import { postAuthorships } from '../db/schema/postContent';
import { logger } from '../utils/logger';
import { queryInt } from '../utils/queryParams';
import { LocalTtlCache } from '../utils/localTtlCache';
import { resolveStatisticsSubject, withStatisticsTimeout } from './statistics.controller';

/** Raw feed telemetry lives this long (`db/expiry.ts`), so no window may be longer. */
export const ACTIVITY_MAX_WINDOW_DAYS = FEED_INTERACTION_RETENTION_DAYS;
const ACTIVITY_DEFAULT_WINDOW_DAYS = 30;
const ACTIVITY_CACHE_TTL_MS = 30_000;
const ACTIVITY_CACHE_MAX_ENTRIES = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface TelemetryCounts {
  /** Feed impression events on the account's posts, every row. */
  impressions: number;
  /** Impressions deduped to one per (viewer, post, UTC day). */
  views: number;
  /** Distinct signed-in viewers with at least one impression. */
  reach: number;
  /** `click` events: a viewer opened one of the posts from a feed. */
  postOpens: number;
}

export interface EngagementCounts {
  likes: number;
  reposts: number;
  replies: number;
  quotes: number;
  /** likes + reposts + replies + quotes */
  interactions: number;
}

export interface ActivityDay extends TelemetryCounts, Omit<EngagementCounts, 'interactions'> {
  /** UTC day, `YYYY-MM-DD`. */
  date: string;
}

export interface AccountActivityPayload {
  period: { startDate: string; endDate: string; days: number; timezone: 'UTC' };
  totals: TelemetryCounts & EngagementCounts & { uniqueViewers: number };
  /**
   * The same counts over the `days` before `startDate`. Telemetry fields are
   * null when that window would start before the 90 days of telemetry kept.
   */
  previous: {
    startDate: string;
    endDate: string;
    impressions: number | null;
    views: number | null;
    reach: number | null;
    postOpens: number | null;
  } & EngagementCounts;
  daily: ActivityDay[];
}

const activityCache = new LocalTtlCache<AccountActivityPayload>({
  ttlMs: ACTIVITY_CACHE_TTL_MS,
  maxEntries: ACTIVITY_CACHE_MAX_ENTRIES,
});

export function requestedActivityDays(value: unknown): number {
  const parsed = queryInt(value);
  return parsed === undefined
    ? ACTIVITY_DEFAULT_WINDOW_DAYS
    : Math.min(ACTIVITY_MAX_WINDOW_DAYS, Math.max(1, parsed));
}

/**
 * The window: the last `days` whole UTC days, today included, so every daily
 * bucket is a full calendar day except today's.
 */
export function activityWindow(days: number, now: Date = new Date()) {
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = new Date(todayStart - (days - 1) * DAY_MS);
  const previousStart = new Date(start.getTime() - days * DAY_MS);
  // The oldest instant telemetry is still guaranteed to exist for.
  const telemetryFloor = now.getTime() - ACTIVITY_MAX_WINDOW_DAYS * DAY_MS;
  return {
    start,
    end: now,
    previousStart,
    previousTelemetryKept: previousStart.getTime() >= telemetryFloor,
    dates: Array.from({ length: days }, (_, i) =>
      new Date(start.getTime() + i * DAY_MS).toISOString().slice(0, 10),
    ),
  };
}

/**
 * The account's posts: the ones it OWNS (accepted owner authorship, the same
 * subject `GET /statistics/user` uses), minus its reposts, whose impressions
 * are views of somebody else's content.
 */
function ownedPosts(subjectId: string) {
  return sql`
    select ${postAuthorships.postId} as post_id
    from ${postAuthorships}
    join ${posts} on ${posts.id} = ${postAuthorships.postId}
    where ${postAuthorships.oxyUserId} = ${subjectId}
      and ${postAuthorships.status} = 'accepted'
      and ${postAuthorships.role} = 'owner'
      and ${posts.type} not in (${sql.join(
        REPOST_TYPE_VALUES.map((type) => sql`${type}`),
        sql`, `,
      )})`;
}

interface TelemetryRow extends Record<string, unknown> {
  period: 'current' | 'previous';
  day: string | null;
  impressions: string | number;
  views: string | number;
  reach: string | number;
  post_opens: string | number;
}

interface EngagementRow extends Record<string, unknown> {
  kind: 'like' | 'repost' | 'reply' | 'quote';
  day: string | null;
  n: string | number;
}

function telemetryOf(row: TelemetryRow | undefined): TelemetryCounts {
  return {
    impressions: Number(row?.impressions ?? 0),
    views: Number(row?.views ?? 0),
    reach: Number(row?.reach ?? 0),
    postOpens: Number(row?.post_opens ?? 0),
  };
}

function engagementOf(rows: EngagementRow[]): EngagementCounts {
  const counts = { likes: 0, reposts: 0, replies: 0, quotes: 0 };
  for (const row of rows) {
    const n = Number(row.n);
    if (row.kind === 'like') counts.likes += n;
    else if (row.kind === 'repost') counts.reposts += n;
    else if (row.kind === 'reply') counts.replies += n;
    else counts.quotes += n;
  }
  return {
    ...counts,
    interactions: counts.likes + counts.reposts + counts.replies + counts.quotes,
  };
}

export async function queryAccountActivity(
  subjectId: string,
  days: number,
  now: Date = new Date(),
): Promise<AccountActivityPayload> {
  const window = activityWindow(days, now);
  const start = window.start.toISOString();
  const end = window.end.toISOString();
  const previousStart = window.previousStart.toISOString();
  const telemetryFrom = window.previousTelemetryKept ? previousStart : start;
  const dayOf = (column: SQLWrapper) => sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD')`;

  const { telemetry, engagement } = await withStatisticsTimeout(async (tx) => {
    // One pass over the telemetry of the account's posts, both periods. The
    // `(period, day)` rows feed the daily series and the `(period)` rows the
    // totals: distinct viewers do not add up across days, so the window's reach
    // is its own aggregate rather than a sum of the daily ones. `views` counts
    // distinct (viewer, post, day) in either grouping, so it does add up.
    const telemetryRows = await tx.execute<TelemetryRow>(sql`
      with owned as (${ownedPosts(subjectId)})
      select period, day,
        count(*) filter (where event = 'impression') as impressions,
        count(distinct (viewer, post, day)) filter (where event = 'impression') as views,
        count(distinct viewer) filter (where event = 'impression') as reach,
        count(*) filter (where event = 'click') as post_opens
      from (
        select
          case when ${feedInteractions.createdAt} >= ${start}::timestamptz
            then 'current' else 'previous' end as period,
          ${dayOf(feedInteractions.createdAt)} as day,
          ${feedInteractions.userId} as viewer,
          ${feedInteractions.postUri} as post,
          ${feedInteractions.event} as event
        from ${feedInteractions}
        join owned on owned.post_id = ${feedInteractions.postUri}
        where ${feedInteractions.event} in ('impression', 'click')
          and ${feedInteractions.createdAt} >= ${telemetryFrom}::timestamptz
          and ${feedInteractions.createdAt} <= ${end}::timestamptz
          and ${feedInteractions.userId} <> ${subjectId}
      ) events
      group by grouping sets ((period, day), (period))
    `);

    // Received engagement, dated by the row that records it. A previous-period
    // row carries a null day; the current period's rows are per day.
    const engagementRows = await tx.execute<EngagementRow>(sql`
      with owned as (${ownedPosts(subjectId)}),
      received as (
        select 'like' as kind, ${likes.createdAt} as at
        from ${likes} join owned on owned.post_id = ${likes.postId}
        where ${likes.value} = 1 and ${likes.provenance} is null
          and ${likes.userId} <> ${subjectId}
          and ${likes.createdAt} >= ${previousStart}::timestamptz
        union all
        select 'repost', ${posts.createdAt}
        from ${posts} join owned on owned.post_id = ${posts.repostOf}
        where ${posts.oxyUserId} is distinct from ${subjectId}
          and ${posts.createdAt} >= ${previousStart}::timestamptz
        union all
        select 'reply', ${posts.createdAt}
        from ${posts} join owned on owned.post_id = ${posts.parentPostId}
        where ${posts.oxyUserId} is distinct from ${subjectId}
          and ${posts.status} = 'published'
          and ${posts.createdAt} >= ${previousStart}::timestamptz
        union all
        select 'quote', ${posts.createdAt}
        from ${posts} join owned on owned.post_id = ${posts.quoteOf}
        where ${posts.oxyUserId} is distinct from ${subjectId}
          and ${posts.status} = 'published'
          and ${posts.createdAt} >= ${previousStart}::timestamptz
      )
      select kind,
        case when at >= ${start}::timestamptz then ${dayOf(sql.raw('at'))} end as day,
        count(*) as n
      from received
      where at <= ${end}::timestamptz
      group by 1, 2
    `);

    return { telemetry: [...telemetryRows], engagement: [...engagementRows] };
  });

  const telemetryTotal = (period: 'current' | 'previous') =>
    telemetry.find((row) => row.period === period && row.day === null);
  const currentEngagement = engagement.filter((row) => row.day !== null);
  const totals = engagementOf(currentEngagement);
  const currentTelemetry = telemetryOf(telemetryTotal('current'));
  const previousTelemetry = telemetryOf(telemetryTotal('previous'));

  return {
    period: { startDate: start, endDate: end, days, timezone: 'UTC' },
    totals: { ...currentTelemetry, uniqueViewers: currentTelemetry.reach, ...totals },
    previous: {
      startDate: previousStart,
      endDate: start,
      ...(window.previousTelemetryKept
        ? previousTelemetry
        : { impressions: null, views: null, reach: null, postOpens: null }),
      ...engagementOf(engagement.filter((row) => row.day === null)),
    },
    daily: window.dates.map((date) => {
      const { interactions: _interactions, ...counts } = engagementOf(
        currentEngagement.filter((row) => row.day === date),
      );
      return {
        date,
        ...telemetryOf(telemetry.find((row) => row.period === 'current' && row.day === date)),
        ...counts,
      };
    }),
  };
}

/**
 * `GET /statistics/user/activity?days=` — event-window activity for the
 * session's account, or for an account the caller operates (`?accountId`, the
 * same gate as `GET /statistics/user`).
 */
export const getAccountActivity = async (req: AuthRequest, res: Response) => {
  try {
    const subject = await resolveStatisticsSubject(req);
    if (!subject.ok) {
      return res.status(subject.status).json({ message: subject.message });
    }
    const days = requestedActivityDays(req.query.days);
    const payload = await activityCache.getOrLoad(`${subject.subjectId}:${days}`, () =>
      queryAccountActivity(subject.subjectId, days),
    );
    res.json(payload);
  } catch (error) {
    logger.error('Error fetching account activity:', error);
    res.status(500).json({
      message: 'Error fetching account activity',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
};
