/**
 * The account activity behind `GET /statistics/user/activity`: what HAPPENED to the account's posts inside a
 * window, by the date it happened.
 *
 * `GET /statistics/user` answers a different question — the lifetime counters
 * of the posts CREATED in a window — and stays as it is for its consumers. Here
 * every number is an event dated inside the window, on ANY of the account's
 * posts, old ones included:
 *
 *  - impressions, deduped views, reach and post opens come from
 *    `feed_interactions`, the feed telemetry, which is kept for 90 days
 *    (`db/expiry.ts`). Only signed-in viewers send telemetry, so anonymous and
 *    direct-link views are not in it.
 *  - likes, reposts, replies and quotes come from the rows that record them, by
 *    their `created_at`. Likes count only votes made on Mention
 *    (`provenance IS NULL`); a removed like deletes its row, so the count is net.
 *
 * The account's own actions are excluded everywhere: the tracker writes the
 * author's impressions before its self-view guard, and liking or replying to
 * your own post is not reception.
 *
 * ## Two read paths, by window length
 *
 *  - Up to {@link ACTIVITY_RAW_MAX_DAYS} days the window is read from the raw
 *    rows, and its reach is the window's own distinct-viewer count.
 *  - Longer windows, up to {@link ACTIVITY_MAX_WINDOW_DAYS}, are read from the
 *    daily summaries in `account_activity_daily` (`accountActivityRollup.ts`
 *    writes them), plus the raw rows for the recent days not summarised yet.
 *    Distinct viewers do not add up across days, so such a window has no reach
 *    total (`null`); each day keeps its own. A day with no summary is left out,
 *    never shown as zero, and `coverage` says how much of the window is there.
 *
 * Only counts leave this module. No viewer identity is selected into the
 * response, and no list of viewers is built.
 */

import { REPOST_TYPE_VALUES } from '@mention/shared-types';
import { and, between, eq, lt, sql, type SQLWrapper } from 'drizzle-orm';
import type { Transaction } from '../../db/postgres';
import { getDb } from '../../db/postgres';
import {
  ACCOUNT_ACTIVITY_DAILY_RETENTION_DAYS,
  accountActivityDaily,
  accountActivityRollupAccounts,
} from '../../db/schema/accountActivityDaily';
import { FEED_INTERACTION_RETENTION_DAYS, feedInteractions } from '../../db/schema/feeds';
import { likes } from '../../db/schema/engagement';
import { posts } from '../../db/schema/posts';
import { postAuthorships } from '../../db/schema/postContent';
import { logger } from '../../utils/logger';
import { notCatalogPostSql } from '../watch/catalogPost';
import { withStatementTimeout } from '../../utils/withStatementTimeout';

/**
 * The longest window read from the raw rows, and so the longest with a reach
 * total. Past it the daily summaries answer.
 */
export const ACTIVITY_RAW_MAX_DAYS = 30;
/** The daily summaries are kept this long (`db/expiry.ts`), so no window may be longer. */
export const ACTIVITY_MAX_WINDOW_DAYS = ACCOUNT_ACTIVITY_DAILY_RETENTION_DAYS;
/** The statistics routes' statement budget. */
const ACTIVITY_QUERY_MAX_TIME_MS = 3_000;
/** A tracked account's `requested_at` is refreshed at most this often by reads. */
const ROLLUP_TOUCH_INTERVAL_MS = 60 * 60 * 1000;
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

type Nullable<T> = { [K in keyof T]: T[K] | null };

export interface AccountActivityPayload {
  period: { startDate: string; endDate: string; days: number; timezone: 'UTC' };
  /** `events`: read from the raw rows. `daily-summaries`: from the daily rollup. */
  source: 'events' | 'daily-summaries';
  /**
   * How much of the window the figures cover. Always complete for `events`.
   * For `daily-summaries`, `since` is the account's first summarised day and
   * `daysCovered` counts the window days present in `daily`.
   */
  coverage: { since: string | null; daysCovered: number; complete: boolean };
  /**
   * `reach` and `uniqueViewers` are the window's distinct viewers on the
   * `events` path, and null on `daily-summaries` (they do not add up across days).
   */
  totals: Omit<TelemetryCounts, 'reach'> &
    EngagementCounts & { reach: number | null; uniqueViewers: number | null };
  /**
   * The same counts over the `days` before `startDate`. On `events`, telemetry
   * fields are null when that window would start before the 90 days of telemetry
   * kept. On `daily-summaries`, every field is null unless every day of it was
   * summarised, and reach is always null.
   */
  previous: { startDate: string; endDate: string } & Nullable<TelemetryCounts> &
    Nullable<EngagementCounts>;
  /** One row per UTC day of the window; on `daily-summaries` days not summarised are left out. */
  daily: ActivityDay[];
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function dayStart(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

function daysBetween(from: Date, count: number): string[] {
  return Array.from({ length: count }, (_, i) => utcDay(new Date(from.getTime() + i * DAY_MS)));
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
  const telemetryFloor = now.getTime() - FEED_INTERACTION_RETENTION_DAYS * DAY_MS;
  return {
    start,
    end: now,
    today: new Date(todayStart),
    previousStart,
    previousTelemetryKept: previousStart.getTime() >= telemetryFloor,
    dates: daysBetween(start, days),
    previousDates: daysBetween(previousStart, days),
  };
}

/**
 * The account's posts: the ones it OWNS (accepted owner authorship, the same
 * subject `GET /statistics/user` uses), minus its reposts, whose impressions
 * are views of somebody else's content, and minus the catalog's films, which
 * are Mention Watch's titles, not the account's posting (docs/film-catalog.md).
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
      )})
      and ${notCatalogPostSql()}`;
}

const dayOf = (column: SQLWrapper) => sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD')`;

/**
 * Received engagement on the account's posts with `created_at` in
 * `[from, to]`, one row per kind and bucket. `bucket` decides the bucket.
 */
function receivedEngagement(
  subjectId: string,
  from: string,
  to: string,
  bucket: (at: SQLWrapper) => SQLWrapper,
) {
  return sql`
    with owned as (${ownedPosts(subjectId)}),
    received as (
      select 'like' as kind, ${likes.createdAt} as at
      from ${likes} join owned on owned.post_id = ${likes.postId}
      where ${likes.value} = 1 and ${likes.provenance} is null
        and ${likes.userId} <> ${subjectId}
        and ${likes.createdAt} >= ${from}::timestamptz
      union all
      select 'repost', ${posts.createdAt}
      from ${posts} join owned on owned.post_id = ${posts.repostOf}
      where ${posts.oxyUserId} is distinct from ${subjectId}
        and ${posts.createdAt} >= ${from}::timestamptz
      union all
      select 'reply', ${posts.createdAt}
      from ${posts} join owned on owned.post_id = ${posts.parentPostId}
      where ${posts.oxyUserId} is distinct from ${subjectId}
        and ${posts.status} = 'published'
        and ${posts.createdAt} >= ${from}::timestamptz
      union all
      select 'quote', ${posts.createdAt}
      from ${posts} join owned on owned.post_id = ${posts.quoteOf}
      where ${posts.oxyUserId} is distinct from ${subjectId}
        and ${posts.status} = 'published'
        and ${posts.createdAt} >= ${from}::timestamptz
    )
    select kind, ${bucket(sql.raw('at'))} as day, count(*) as n
    from received
    where at <= ${to}::timestamptz
    group by 1, 2
  `;
}

interface TelemetryRow extends Record<string, unknown> {
  period?: 'current' | 'previous';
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

/**
 * One row per UTC day in `[from, to]` (`from` a UTC midnight), zero-filled:
 * the raw figures for each day on its own. Shared by the rollup, which stores
 * them, and the long-window read, which uses them for the days not summarised
 * yet. Runs on the caller's transaction, so the caller owns the budget.
 */
export async function dailyActivityIn(
  tx: Transaction,
  subjectId: string,
  from: Date,
  to: Date,
): Promise<ActivityDay[]> {
  const fromIso = from.toISOString();
  const toIso = to.toISOString();
  const telemetry = [
    ...(await tx.execute<TelemetryRow>(sql`
      with owned as (${ownedPosts(subjectId)})
      select ${dayOf(feedInteractions.createdAt)} as day,
        count(*) filter (where ${feedInteractions.event} = 'impression') as impressions,
        count(distinct (${feedInteractions.userId}, ${feedInteractions.postUri}))
          filter (where ${feedInteractions.event} = 'impression') as views,
        count(distinct ${feedInteractions.userId})
          filter (where ${feedInteractions.event} = 'impression') as reach,
        count(*) filter (where ${feedInteractions.event} = 'click') as post_opens
      from ${feedInteractions}
      join owned on owned.post_id = ${feedInteractions.postUri}
      where ${feedInteractions.event} in ('impression', 'click')
        and ${feedInteractions.createdAt} >= ${fromIso}::timestamptz
        and ${feedInteractions.createdAt} <= ${toIso}::timestamptz
        and ${feedInteractions.userId} <> ${subjectId}
      group by 1
    `)),
  ];
  const engagement = [
    ...(await tx.execute<EngagementRow>(
      receivedEngagement(subjectId, fromIso, toIso, (at) => dayOf(at)),
    )),
  ];
  const count = Math.max(0, Math.floor((to.getTime() - from.getTime()) / DAY_MS) + 1);
  return daysBetween(from, count)
    .filter((date) => dayStart(date).getTime() <= to.getTime())
    .map((date) => {
      const { interactions: _interactions, ...counts } = engagementOf(
        engagement.filter((row) => row.day === date),
      );
      return { date, ...telemetryOf(telemetry.find((row) => row.day === date)), ...counts };
    });
}

export async function queryAccountActivity(
  subjectId: string,
  days: number,
  now: Date = new Date(),
): Promise<AccountActivityPayload> {
  return days <= ACTIVITY_RAW_MAX_DAYS
    ? queryRawActivity(subjectId, days, now)
    : querySummarisedActivity(subjectId, days, now);
}

/** A window of at most {@link ACTIVITY_RAW_MAX_DAYS} days, from the raw rows. */
async function queryRawActivity(
  subjectId: string,
  days: number,
  now: Date,
): Promise<AccountActivityPayload> {
  const window = activityWindow(days, now);
  const start = window.start.toISOString();
  const end = window.end.toISOString();
  const previousStart = window.previousStart.toISOString();
  const telemetryFrom = window.previousTelemetryKept ? previousStart : start;

  const { telemetry, engagement } = await withStatementTimeout(
    ACTIVITY_QUERY_MAX_TIME_MS,
    async (tx) => {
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
      const engagementRows = await tx.execute<EngagementRow>(
        receivedEngagement(
          subjectId,
          previousStart,
          end,
          (at) => sql`case when ${at} >= ${start}::timestamptz then ${dayOf(at)} end`,
        ),
      );

      return { telemetry: [...telemetryRows], engagement: [...engagementRows] };
    },
    // Both reads see ONE snapshot, so a like landing between them cannot be
    // counted by one and missed by the other.
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );

  const telemetryTotal = (period: 'current' | 'previous') =>
    telemetry.find((row) => row.period === period && row.day === null);
  const currentEngagement = engagement.filter((row) => row.day !== null);
  const totals = engagementOf(currentEngagement);
  const currentTelemetry = telemetryOf(telemetryTotal('current'));
  const previousTelemetry = telemetryOf(telemetryTotal('previous'));

  return {
    period: { startDate: start, endDate: end, days, timezone: 'UTC' },
    source: 'events',
    coverage: { since: utcDay(window.start), daysCovered: days, complete: true },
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
 * Keep the account tracked by the rollup. Best effort: a failed write never
 * fails the read, and the write is skipped while the last touch is recent.
 */
async function touchRollupAccount(subjectId: string, now: Date): Promise<void> {
  try {
    await getDb()
      .insert(accountActivityRollupAccounts)
      .values({ oxyUserId: subjectId, requestedAt: now })
      .onConflictDoUpdate({
        target: accountActivityRollupAccounts.oxyUserId,
        set: { requestedAt: now },
        setWhere: lt(
          accountActivityRollupAccounts.requestedAt,
          new Date(now.getTime() - ROLLUP_TOUCH_INTERVAL_MS),
        ),
      });
  } catch (error) {
    logger.warn('[accountActivity] could not track the account for the daily rollup', error);
  }
}

function sumDays(days: ActivityDay[]) {
  const sum = {
    impressions: 0,
    views: 0,
    postOpens: 0,
    likes: 0,
    reposts: 0,
    replies: 0,
    quotes: 0,
  };
  for (const day of days) {
    sum.impressions += day.impressions;
    sum.views += day.views;
    sum.postOpens += day.postOpens;
    sum.likes += day.likes;
    sum.reposts += day.reposts;
    sum.replies += day.replies;
    sum.quotes += day.quotes;
  }
  return { ...sum, interactions: sum.likes + sum.reposts + sum.replies + sum.quotes };
}

/**
 * A window longer than {@link ACTIVITY_RAW_MAX_DAYS} days: the daily summaries,
 * plus the raw rows for the days after the last summarised one (today, as a
 * rule), at most {@link ACTIVITY_RAW_MAX_DAYS} of them.
 */
async function querySummarisedActivity(
  subjectId: string,
  days: number,
  now: Date,
): Promise<AccountActivityPayload> {
  const window = activityWindow(days, now);
  await touchRollupAccount(subjectId, now);

  const { summaries, since, tail } = await withStatementTimeout(
    ACTIVITY_QUERY_MAX_TIME_MS,
    async (tx) => {
      const [state] = await tx
        .select({ rolledThrough: accountActivityRollupAccounts.rolledThrough })
        .from(accountActivityRollupAccounts)
        .where(eq(accountActivityRollupAccounts.oxyUserId, subjectId));
      const [first] = await tx
        .select({ day: sql<string | null>`min(${accountActivityDaily.day})` })
        .from(accountActivityDaily)
        .where(eq(accountActivityDaily.oxyUserId, subjectId));
      const rows = await tx
        .select()
        .from(accountActivityDaily)
        .where(
          and(
            eq(accountActivityDaily.oxyUserId, subjectId),
            between(accountActivityDaily.day, utcDay(window.previousStart), utcDay(window.today)),
          ),
        );

      // The raw tail starts the day after the last summary, inside the window,
      // and never reaches further back than the raw read's own limit.
      const rawFloor = window.today.getTime() - (ACTIVITY_RAW_MAX_DAYS - 1) * DAY_MS;
      const afterSummaries = state?.rolledThrough
        ? dayStart(state.rolledThrough).getTime() + DAY_MS
        : rawFloor;
      const tailStart = new Date(Math.max(window.start.getTime(), afterSummaries, rawFloor));
      const tailDays =
        tailStart.getTime() <= window.end.getTime()
          ? await dailyActivityIn(tx, subjectId, tailStart, window.end)
          : [];
      return { summaries: rows, since: first?.day ?? null, tail: tailDays };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );

  const byDay = new Map<string, ActivityDay>();
  for (const row of summaries) {
    byDay.set(row.day, {
      date: row.day,
      impressions: row.impressions,
      views: row.views,
      reach: row.reach,
      postOpens: row.postOpens,
      likes: row.likes,
      reposts: row.reposts,
      replies: row.replies,
      quotes: row.quotes,
    });
  }
  for (const day of tail) byDay.set(day.date, day);

  const daily = window.dates.flatMap((date) => byDay.get(date) ?? []);
  const previousDays = window.previousDates.flatMap((date) => byDay.get(date) ?? []);
  const previousComplete = previousDays.length === window.previousDates.length;
  const current = sumDays(daily);
  const previous = sumDays(previousDays);
  const tailSince = tail[0]?.date ?? null;

  return {
    period: {
      startDate: window.start.toISOString(),
      endDate: window.end.toISOString(),
      days,
      timezone: 'UTC',
    },
    source: 'daily-summaries',
    coverage: {
      since: since ?? tailSince,
      daysCovered: daily.length,
      complete: daily.length === window.dates.length,
    },
    totals: { ...current, reach: null, uniqueViewers: null },
    previous: {
      startDate: window.previousStart.toISOString(),
      endDate: window.start.toISOString(),
      ...(previousComplete
        ? { ...previous, reach: null }
        : {
            impressions: null,
            views: null,
            reach: null,
            postOpens: null,
            likes: null,
            reposts: null,
            replies: null,
            quotes: null,
            interactions: null,
          }),
    },
    daily,
  };
}
