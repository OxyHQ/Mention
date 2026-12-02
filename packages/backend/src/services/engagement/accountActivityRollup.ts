/**
 * The daily account activity rollup: summarises each tracked account's activity
 * per UTC day into `account_activity_daily`, so `GET /statistics/user/activity`
 * can serve windows past the 90 days the raw feed telemetry is kept, up to the
 * 13 months the summaries are kept.
 *
 * ## Which accounts, and how far back
 *
 * Only accounts in `account_activity_rollup_accounts`: an account enters it by
 * asking for a window longer than the raw read serves, and stays while it asked
 * within {@link ROLLUP_TRACKING_WINDOW_DAYS}. Nothing is rolled for accounts
 * nobody reads, and there is no platform-wide backfill.
 *
 * Each roll summarises the days after the account's `rolled_through` up to
 * yesterday (today is still happening, and the read path takes it raw). A first
 * roll, or one after a long pause, starts no further back than
 * {@link ROLLUP_RAW_FLOOR_DAYS} days: the raw telemetry is kept 90 days, and a day
 * at the edge may already be partly swept. A day the raw rows no longer hold is
 * never written, so it stays absent rather than becoming a false zero.
 *
 * Every rolled day gets a row, zeros included, so "a row exists" means "this day
 * was measured".
 *
 * ## Operational invariants (as `followerSnapshotJob`)
 *
 *  - Started ONLY by `startSchedulers()` on the elected leader, and env-gated on
 *    `REDIS_URL` like the other single-writer sweeps.
 *  - Timers are `unref`'d; ticks never overlap; nothing throws into a timer.
 *  - Bounded work per tick: at most {@link ROLLUP_ACCOUNTS_PER_TICK} accounts, each
 *    under its own statement budget. A failing account is retried after
 *    {@link ROLLUP_RETRY_AFTER_MS}, not on every tick.
 *  - Rolling a day twice writes the same row (upsert), so a retry or a change of
 *    leader mid-tick is harmless.
 */

import { and, asc, eq, gte, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { isRedisRuntimeConfigured } from '../../config';
import { getDb } from '../../db/postgres';
import {
  accountActivityDaily,
  accountActivityRollupAccounts,
} from '../../db/schema/accountActivityDaily';
import { FEED_INTERACTION_RETENTION_DAYS } from '../../db/schema/feeds';
import { logger } from '../../utils/logger';
import { withStatementTimeout } from '../../utils/withStatementTimeout';
import { dailyActivityIn } from './accountActivity';

const DAY_MS = 24 * 60 * 60 * 1000;

/** An account stays tracked this long after it last asked for a long window. */
export const ROLLUP_TRACKING_WINDOW_DAYS = 30;
/**
 * The oldest day a roll may summarise, in days before today: inside the raw
 * telemetry's 90 days with a margin, so the expiry sweep has not touched it.
 */
export const ROLLUP_RAW_FLOOR_DAYS = FEED_INTERACTION_RETENTION_DAYS - 2;
/** Accounts rolled per tick. */
export const ROLLUP_ACCOUNTS_PER_TICK = 100;
/** One account's roll (up to {@link ROLLUP_RAW_FLOOR_DAYS} days of its activity). */
const ROLLUP_ACCOUNT_MAX_TIME_MS = 30_000;
/** A failed account waits this long before its next attempt. */
export const ROLLUP_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
/** How often the leader looks for accounts to roll. */
const ROLLUP_CHECK_INTERVAL_MS = 30 * 60 * 1000;
/** Defer the first tick so boot is never contended. */
const ROLLUP_START_DELAY_MS = 7 * 60 * 1000;

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function todayStart(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

/**
 * Summarise one account's un-rolled days up to yesterday and advance its
 * `rolled_through`. Returns the number of days written.
 */
export async function rollAccountActivity(
  oxyUserId: string,
  rolledThrough: string | null,
  now: Date = new Date(),
): Promise<number> {
  const today = todayStart(now);
  const yesterday = new Date(today - DAY_MS);
  const floor = today - ROLLUP_RAW_FLOOR_DAYS * DAY_MS;
  const next = rolledThrough
    ? new Date(`${rolledThrough}T00:00:00.000Z`).getTime() + DAY_MS
    : floor;
  const from = new Date(Math.max(next, floor));
  if (from.getTime() > yesterday.getTime()) return 0;
  // The last instant of yesterday: the range read is inclusive.
  const to = new Date(today - 1);

  return withStatementTimeout(ROLLUP_ACCOUNT_MAX_TIME_MS, async (tx) => {
    const days = await dailyActivityIn(tx, oxyUserId, from, to);
    if (days.length > 0) {
      await tx
        .insert(accountActivityDaily)
        .values(
          days.map(({ date, ...counts }) => ({ oxyUserId, day: date, ...counts, rolledAt: now })),
        )
        .onConflictDoUpdate({
          target: [accountActivityDaily.oxyUserId, accountActivityDaily.day],
          set: {
            impressions: sql`excluded.impressions`,
            views: sql`excluded.views`,
            reach: sql`excluded.reach`,
            postOpens: sql`excluded.post_opens`,
            likes: sql`excluded.likes`,
            reposts: sql`excluded.reposts`,
            replies: sql`excluded.replies`,
            quotes: sql`excluded.quotes`,
            rolledAt: sql`excluded.rolled_at`,
          },
        });
    }
    await tx
      .update(accountActivityRollupAccounts)
      .set({ rolledThrough: utcDay(yesterday), failedAt: null })
      .where(eq(accountActivityRollupAccounts.oxyUserId, oxyUserId));
    return days.length;
  });
}

/**
 * One tick: the tracked accounts not rolled through yesterday, least rolled
 * first, skipping those that failed recently.
 */
export async function runAccountActivityRollup(now: Date = new Date()): Promise<{
  accounts: number;
  days: number;
  failed: number;
}> {
  const yesterday = utcDay(new Date(todayStart(now) - DAY_MS));
  const due = await getDb()
    .select({
      oxyUserId: accountActivityRollupAccounts.oxyUserId,
      rolledThrough: accountActivityRollupAccounts.rolledThrough,
    })
    .from(accountActivityRollupAccounts)
    .where(
      and(
        gte(
          accountActivityRollupAccounts.requestedAt,
          new Date(now.getTime() - ROLLUP_TRACKING_WINDOW_DAYS * DAY_MS),
        ),
        or(
          isNull(accountActivityRollupAccounts.rolledThrough),
          lt(accountActivityRollupAccounts.rolledThrough, yesterday),
        ),
        or(
          isNull(accountActivityRollupAccounts.failedAt),
          lte(
            accountActivityRollupAccounts.failedAt,
            new Date(now.getTime() - ROLLUP_RETRY_AFTER_MS),
          ),
        ),
      ),
    )
    .orderBy(
      sql`${accountActivityRollupAccounts.rolledThrough} asc nulls first`,
      asc(accountActivityRollupAccounts.oxyUserId),
    )
    .limit(ROLLUP_ACCOUNTS_PER_TICK);

  let days = 0;
  let failed = 0;
  for (const account of due) {
    try {
      days += await rollAccountActivity(account.oxyUserId, account.rolledThrough, now);
    } catch (error) {
      failed += 1;
      logger.warn('[AccountActivityRollup] roll failed; retrying later', {
        oxyUserId: account.oxyUserId,
        error: error instanceof Error ? error.message : String(error),
      });
      await getDb()
        .update(accountActivityRollupAccounts)
        .set({ failedAt: now })
        .where(eq(accountActivityRollupAccounts.oxyUserId, account.oxyUserId))
        .catch(() => undefined);
    }
  }
  return { accounts: due.length, days, failed };
}

export class AccountActivityRollupJob {
  private interval: ReturnType<typeof setInterval> | null = null;
  private startTimeout: ReturnType<typeof setTimeout> | null = null;
  private isRunning = false;
  private isRolling = false;

  /** Start the leader-gated rollup. Idempotent; env-gated on REDIS_URL. */
  start(): void {
    if (this.isRunning) return;
    if (!isRedisRuntimeConfigured()) {
      logger.info('[AccountActivityRollup] REDIS_URL not set — daily rollup disabled');
      return;
    }
    this.isRunning = true;
    this.startTimeout = setTimeout(() => {
      this.startTimeout = null;
      void this.tick();
      this.interval = setInterval(() => void this.tick(), ROLLUP_CHECK_INTERVAL_MS);
      this.interval.unref?.();
    }, ROLLUP_START_DELAY_MS);
    this.startTimeout.unref?.();
    logger.info('[AccountActivityRollup] started (leader-gated daily activity summaries)');
  }

  /** Stop the rollup and cancel a pending first tick. Idempotent. */
  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    if (this.startTimeout) {
      clearTimeout(this.startTimeout);
      this.startTimeout = null;
    }
    this.isRunning = false;
  }

  private async tick(): Promise<void> {
    if (this.isRolling) return;
    this.isRolling = true;
    try {
      const result = await runAccountActivityRollup();
      if (result.accounts > 0) logger.info('[AccountActivityRollup] tick', result);
    } catch (error) {
      logger.warn('[AccountActivityRollup] tick failed', error);
    } finally {
      this.isRolling = false;
    }
  }
}

export const accountActivityRollupJob = new AccountActivityRollupJob();
