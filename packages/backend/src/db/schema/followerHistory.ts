import { sql } from 'drizzle-orm';
import { check, date, index, integer, pgTable, text, unique } from 'drizzle-orm/pg-core';
import { generatedId, inList, timestamptz } from '@oxy.so/db';

/**
 * 400 days (13 months, the owner's rollup window for account insights, #2371):
 * enough for a year-over-year comparison of the same month.
 */
export const ACCOUNT_FOLLOWER_DAILY_RETENTION_SECONDS = 400 * 24 * 60 * 60;

/**
 * Where a daily point came from.
 *
 * - `sample`: a follower count read from Oxy for this day (the snapshot sweep, or
 *   the account reading its own insights). The last sample of the UTC day wins.
 * - `snapshot`: copied from an older `author_follower_snapshots` sample (the last
 *   one of that UTC day) when the account first asked for its history. Real
 *   counts, kept apart only so a reader can tell the backfill from live sampling.
 */
export const ACCOUNT_FOLLOWER_DAILY_SOURCES = ['sample', 'snapshot'] as const;
export type AccountFollowerDailySource = (typeof ACCOUNT_FOLLOWER_DAILY_SOURCES)[number];

/**
 * `account_follower_daily` — one follower count per account per UTC day.
 *
 * Oxy owns the follow graph and Mention never sees a local follow's timestamp,
 * so this is a series of COUNTS sampled over time: a day's change is net (gains
 * minus losses), and a day nobody sampled has no row. Missing days are absent,
 * never zero-filled, and history starts when sampling of the account began.
 *
 * Written by `services/accounts/followerHistory.ts`; bounded by a 13-month entry
 * in `db/expiry.ts` keyed on `sampled_at`.
 */
export const accountFollowerDaily = pgTable(
  'account_follower_daily',
  {
    id: generatedId(),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    /** The UTC day the count describes. */
    day: date({ mode: 'string' }).notNull(),
    followers: integer().notNull(),
    /** Oxy's following count, when its summary carried one. */
    following: integer(),
    /** When the count was read. Also the expiry column — see `db/expiry.ts`. */
    sampledAt: timestamptz().notNull().defaultNow(),
    source: text({ enum: ACCOUNT_FOLLOWER_DAILY_SOURCES }).notNull().default('sample'),
    /**
     * The last time the account asked for its own follower history. Accounts asked
     * for within the tracking window are sampled by every sweep, whether or not
     * they posted, so the account reading its insights always has a series.
     */
    requestedAt: timestamptz(),
  },
  (t) => [
    unique('account_follower_daily_owner_day_key').on(t.oxyUserId, t.day),
    check('account_follower_daily_followers_check', sql`${t.followers} >= 0`),
    check(
      'account_follower_daily_following_check',
      sql`${t.following} is null or ${t.following} >= 0`,
    ),
    check(
      'account_follower_daily_source_check',
      sql`${t.source} in (${sql.raw(inList(ACCOUNT_FOLLOWER_DAILY_SOURCES))})`,
    ),
    // Required by the expiry sweep.
    index('account_follower_daily_sampled_at_idx').on(t.sampledAt),
    // "Who asked recently": the sweep's tracked-account read.
    index('account_follower_daily_requested_at_idx')
      .on(t.requestedAt)
      .where(sql`${t.requestedAt} is not null`),
  ],
);
