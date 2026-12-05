/**
 * Daily follower history (`account_follower_daily`, #2371).
 *
 * Oxy owns the follow graph and sends Mention only COUNTS (the cached user
 * summary), never when a local follow happened. So the history is a series of
 * counts sampled over time, one point per account per UTC day:
 *
 *  - The follower snapshot sweep (`followerSnapshotJob.ts`, leader-gated, every
 *    six hours) hands the counts it already resolved for `risingCreators` to
 *    {@link runFollowerHistoryRollup}, which also samples every account that
 *    asked for its own history within {@link FOLLOWER_HISTORY_TRACKING_WINDOW_MS}.
 *    The sweep's own snapshot writes are untouched.
 *  - Reading your own history records today's live count for you
 *    ({@link recordFollowerSamples} with `requested`), which is also what puts the
 *    account on the tracked list.
 *  - The last sample of a UTC day wins.
 *  - Days nobody sampled have no row. Nothing is interpolated or zero-filled. The
 *    only history older than sampling is {@link backfillFromSnapshots}: the real
 *    `author_follower_snapshots` samples (≤ 30 days) that predate the account's
 *    first daily row, stored with `source = 'snapshot'`.
 */

import { and, asc, eq, gte, lt, min, sql } from 'drizzle-orm';
import { qualified } from '@oxy.so/db';
import { getDb, type Transaction } from '../../db/postgres';
import { authorFollowerSnapshots } from '../../db/schema/discovery';
import { federatedFollows } from '../../db/schema/federation';
import {
  type AccountFollowerDailySource,
  accountFollowerDaily,
} from '../../db/schema/followerHistory';
import { resolveUserSummaries } from '../posts/PostHydrationService';
import type { CachedUserSummary } from './userSummaryCache';
import { logger } from '../../utils/logger';

/** An account that read its follower history within this span is sampled by every sweep. 30 days. */
export const FOLLOWER_HISTORY_TRACKING_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** Upper bound on tracked accounts resolved per sweep (bounds the Oxy fetch + upsert). */
export const FOLLOWER_HISTORY_MAX_TRACKED_ACCOUNTS = 2000;

/** The longest window a reader may ask for: the 13-month retention. */
export const FOLLOWER_HISTORY_MAX_DAYS = 400;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface FollowerCountSample {
  oxyUserId: string;
  followers: number;
  following: number | null;
}

export interface FollowerHistoryPoint {
  date: string;
  followers: number;
  /** Net change from the previous UTC day's point; `null` when that day has no point. */
  change: number | null;
  source: AccountFollowerDailySource;
}

/** The UTC day of an instant, `YYYY-MM-DD`. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** `day` (`YYYY-MM-DD`) moved by `offset` whole days. */
export function shiftDay(day: string, offset: number): string {
  return utcDay(new Date(Date.parse(`${day}T00:00:00.000Z`) + offset * DAY_MS));
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * A sample from a cached summary, or `null` when Oxy did not report a usable
 * follower count (a placeholder summary has none). A bad following count is
 * dropped on its own; it never costs the follower count.
 */
export function sampleFromSummary(
  oxyUserId: string,
  summary: CachedUserSummary | undefined,
): FollowerCountSample | null {
  if (!summary || !isCount(summary.followerCount)) return null;
  return {
    oxyUserId,
    followers: summary.followerCount,
    following: isCount(summary.followingCount) ? summary.followingCount : null,
  };
}

/**
 * Upsert one point per sample for the UTC day of `at`. A later sample replaces an
 * earlier one of the same day (and a backfilled point); an older one never
 * replaces a newer one. With `requested`, the rows also mark the accounts as
 * having asked for their history, which keeps them on the tracked list.
 */
export async function recordFollowerSamples(
  samples: readonly FollowerCountSample[],
  at: Date,
  options: { requested?: boolean } = {},
): Promise<number> {
  const unique = new Map<string, FollowerCountSample>();
  for (const sample of samples) unique.set(sample.oxyUserId, sample);
  if (unique.size === 0) return 0;

  const day = utcDay(at);
  const requestedAt = options.requested ? at : null;
  const rows = [...unique.values()].map((sample) => ({
    oxyUserId: sample.oxyUserId,
    day,
    followers: sample.followers,
    following: sample.following,
    sampledAt: at,
    source: 'sample' as const,
    requestedAt,
  }));

  await getDb()
    .insert(accountFollowerDaily)
    .values(rows)
    .onConflictDoUpdate({
      target: [accountFollowerDaily.oxyUserId, accountFollowerDaily.day],
      set: {
        followers: sql`excluded.followers`,
        following: sql`excluded.following`,
        sampledAt: sql`excluded.sampled_at`,
        source: sql`excluded.source`,
        // A sweep's sample must not erase the account's own request time.
        requestedAt: sql`coalesce(excluded.requested_at, ${qualified(accountFollowerDaily.requestedAt)})`,
      },
      setWhere: sql`excluded.sampled_at >= ${qualified(accountFollowerDaily.sampledAt)}`,
    });
  return rows.length;
}

/** Accounts that asked for their follower history within the tracking window. */
export async function selectTrackedAccounts(now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - FOLLOWER_HISTORY_TRACKING_WINDOW_MS);
  const rows = await getDb()
    .selectDistinct({ oxyUserId: accountFollowerDaily.oxyUserId })
    .from(accountFollowerDaily)
    .where(gte(accountFollowerDaily.requestedAt, since))
    .limit(FOLLOWER_HISTORY_MAX_TRACKED_ACCOUNTS);
  return rows.map((row) => row.oxyUserId);
}

/**
 * The daily-history half of a follower snapshot sweep: record the counts the
 * sweep already resolved, then resolve and record every tracked account the sweep
 * did not sample. Never throws: the history is a side product of the sweep and
 * must not fail it.
 */
export async function runFollowerHistoryRollup(
  sampled: ReadonlyMap<string, CachedUserSummary>,
  at: Date = new Date(),
): Promise<void> {
  try {
    const samples: FollowerCountSample[] = [];
    for (const [oxyUserId, summary] of sampled) {
      const sample = sampleFromSummary(oxyUserId, summary);
      if (sample) samples.push(sample);
    }

    const tracked = (await selectTrackedAccounts(at)).filter((id) => !sampled.has(id));
    if (tracked.length > 0) {
      const summaries = await resolveUserSummaries(tracked);
      for (const oxyUserId of tracked) {
        const sample = sampleFromSummary(oxyUserId, summaries.get(oxyUserId));
        if (sample) samples.push(sample);
      }
    }

    const written = await recordFollowerSamples(samples, at);
    if (written > 0) {
      logger.info('[FollowerHistory] recorded daily follower counts', {
        count: written,
        tracked: tracked.length,
      });
    }
  } catch (error) {
    logger.warn('[FollowerHistory] daily rollup failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Copy the account's `author_follower_snapshots` samples that predate its first
 * daily point into the history, one per UTC day (the day's last sample), marked
 * `source = 'snapshot'`. These are real counts the sweep took before daily
 * history existed; the snapshot table keeps 30 days, so that is the furthest back
 * this reaches. Once copied, the earliest daily point moves back and a later call
 * finds nothing to copy. Returns how many days were added.
 */
export async function backfillFromSnapshots(oxyUserId: string): Promise<number> {
  const db = getDb();
  const [first] = await db
    .select({ day: min(accountFollowerDaily.day) })
    .from(accountFollowerDaily)
    .where(eq(accountFollowerDaily.oxyUserId, oxyUserId));

  const conditions = [eq(authorFollowerSnapshots.oxyUserId, oxyUserId)];
  if (first?.day) {
    conditions.push(lt(authorFollowerSnapshots.at, new Date(`${first.day}T00:00:00.000Z`)));
  }
  const snapshots = await db
    .select({
      followerCount: authorFollowerSnapshots.followerCount,
      at: authorFollowerSnapshots.at,
    })
    .from(authorFollowerSnapshots)
    .where(and(...conditions))
    .orderBy(asc(authorFollowerSnapshots.at));
  if (snapshots.length === 0) return 0;

  // Ascending, so the last write per day is that day's last sample.
  const lastOfDay = new Map<string, { followers: number; at: Date }>();
  for (const snapshot of snapshots) {
    lastOfDay.set(utcDay(snapshot.at), { followers: snapshot.followerCount, at: snapshot.at });
  }
  const rows = [...lastOfDay].map(([day, point]) => ({
    oxyUserId,
    day,
    followers: point.followers,
    following: null,
    sampledAt: point.at,
    source: 'snapshot' as const,
  }));
  const inserted = await db
    .insert(accountFollowerDaily)
    .values(rows)
    .onConflictDoNothing({ target: [accountFollowerDaily.oxyUserId, accountFollowerDaily.day] })
    .returning({ day: accountFollowerDaily.day });
  return inserted.length;
}

/**
 * Turn stored points (ascending by day) into the wire series for days `>= fromDay`.
 * A point's change is against the PREVIOUS UTC day's point only; across a gap it
 * is `null` rather than a multi-day delta passed off as one day's.
 */
export function buildFollowerSeries(
  points: ReadonlyArray<{ day: string; followers: number; source: AccountFollowerDailySource }>,
  fromDay: string,
): FollowerHistoryPoint[] {
  const series: FollowerHistoryPoint[] = [];
  let previous: { day: string; followers: number } | null = null;
  for (const point of points) {
    if (point.day >= fromDay) {
      const change =
        previous && shiftDay(previous.day, 1) === point.day
          ? point.followers - previous.followers
          : null;
      series.push({ date: point.day, followers: point.followers, change, source: point.source });
    }
    previous = point;
  }
  return series;
}

export interface StoredFollowerHistory {
  /** The account's first stored day, or `null` if it has none. */
  since: string | null;
  /** Points from the day before `fromDay` onward, ascending (the extra day prices the first change). */
  points: Array<{ day: string; followers: number; source: AccountFollowerDailySource }>;
}

/** Read the stored history of one account for a window starting at `fromDay`. */
export async function readFollowerHistory(
  db: Transaction,
  oxyUserId: string,
  fromDay: string,
): Promise<StoredFollowerHistory> {
  const [first] = await db
    .select({ day: min(accountFollowerDaily.day) })
    .from(accountFollowerDaily)
    .where(eq(accountFollowerDaily.oxyUserId, oxyUserId));
  const points = await db
    .select({
      day: accountFollowerDaily.day,
      followers: accountFollowerDaily.followers,
      source: accountFollowerDaily.source,
    })
    .from(accountFollowerDaily)
    .where(
      and(
        eq(accountFollowerDaily.oxyUserId, oxyUserId),
        gte(accountFollowerDaily.day, shiftDay(fromDay, -1)),
      ),
    )
    .orderBy(asc(accountFollowerDaily.day));
  return { since: first?.day ?? null, points };
}

/**
 * Remote (fediverse) follow edges of `oxyUserId` first recorded at or after
 * `since` and accepted now. A gain count only: a remote follower who left is not
 * subtracted, and local (Oxy) follows are not in this table at all.
 */
export async function countRemoteFollowersGained(
  db: Transaction,
  oxyUserId: string,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(federatedFollows)
    .where(
      and(
        eq(federatedFollows.localUserId, oxyUserId),
        eq(federatedFollows.direction, 'inbound'),
        eq(federatedFollows.status, 'accepted'),
        gte(federatedFollows.createdAt, since),
      ),
    );
  return row?.count ?? 0;
}
