import { sql } from 'drizzle-orm';
import { check, date, index, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { timestamptz } from '@oxy.so/db';

/**
 * 400 days (13 months, the owner-approved window for daily insights summaries,
 * #2371): a year-over-year comparison of the same month, then the day is gone.
 */
export const ACCOUNT_ACTIVITY_DAILY_RETENTION_DAYS = 400;
export const ACCOUNT_ACTIVITY_DAILY_RETENTION_SECONDS =
  ACCOUNT_ACTIVITY_DAILY_RETENTION_DAYS * 24 * 60 * 60;

/**
 * `account_activity_daily` — what happened to an account's posts on one UTC
 * day, the same figures `GET /statistics/user/activity` reports, summarised so a
 * window can reach past the 90 days the raw feed telemetry is kept.
 *
 * Written only by the rollup (`services/engagement/accountActivityRollup.ts`),
 * which writes a row for EVERY day it rolls, zeros included: a day with a row
 * was measured, a day without one was not, so a reader never mistakes a gap in
 * the summaries for a day of no activity.
 *
 * `reach` is that DAY's distinct signed-in viewers. Distinct viewers do not add
 * up across days, so no window total is derived from it.
 *
 * Counts only: no viewer id, list or IP is stored.
 */
export const accountActivityDaily = pgTable(
  'account_activity_daily',
  {
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    /** The UTC day the counts describe. */
    day: date({ mode: 'string' }).notNull(),
    impressions: integer().notNull().default(0),
    views: integer().notNull().default(0),
    reach: integer().notNull().default(0),
    postOpens: integer().notNull().default(0),
    likes: integer().notNull().default(0),
    reposts: integer().notNull().default(0),
    replies: integer().notNull().default(0),
    quotes: integer().notNull().default(0),
    rolledAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.oxyUserId, t.day] }),
    check(
      'account_activity_daily_nonnegative',
      sql`${t.impressions} >= 0 and ${t.views} >= 0 and ${t.reach} >= 0 and ${t.postOpens} >= 0 and ${t.likes} >= 0 and ${t.reposts} >= 0 and ${t.replies} >= 0 and ${t.quotes} >= 0`,
    ),
    // The expiry sweep's range predicate; the primary key leads with the account.
    index('account_activity_daily_day_idx').on(t.day),
  ],
);

/**
 * `account_activity_rollup_accounts` — the accounts the rollup keeps summarised,
 * and how far it has got for each.
 *
 * An account is tracked once it asks for a window longer than the raw read
 * serves, and stays tracked while it keeps asking. The rollup then covers the
 * days the raw telemetry still holds and every day after, so its history only
 * grows while somebody reads it. Nothing is rolled for accounts nobody asks
 * about.
 */
export const accountActivityRollupAccounts = pgTable(
  'account_activity_rollup_accounts',
  {
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().primaryKey(),
    /** The last time the account asked for a long window. Also the expiry column. */
    requestedAt: timestamptz().notNull().defaultNow(),
    /** The last UTC day summarised; null until the first roll. */
    rolledThrough: date({ mode: 'string' }),
    /** The last failed roll, so a failing account is retried later rather than every tick. */
    failedAt: timestamptz(),
  },
  (t) => [
    // "Who asked recently": the rollup's account read, and the expiry sweep.
    index('account_activity_rollup_accounts_requested_at_idx').on(t.requestedAt),
  ],
);
