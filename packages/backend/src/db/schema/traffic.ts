/**
 * Anonymous daily traffic counters (OxyHQ/Mention#2371): visits to a local
 * profile and clicks on links inside a local post.
 *
 * Aggregates only, in the style of `commerce_post_daily_metrics` and
 * `mention_job_daily_metrics`: one row per subject per UTC day, holding counts.
 * There is no viewer, IP, session or user-agent column, so no query over these
 * tables can name or list who visited or clicked. The events are reported only
 * by devices whose owner opted in to anonymous usage statistics, and the server
 * dedupes them per viewer per day in Redis (`services/traffic/trafficEvents.ts`)
 * with a key that never reaches this database.
 *
 * Both tables expire after {@link TRAFFIC_METRICS_RETENTION_SECONDS}
 * (`db/expiry.ts`): thirteen months of history, then the row is deleted.
 */

import { sql } from 'drizzle-orm';
import { check, date, index, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { posts } from './posts';

/** ~13 months: a year-over-year comparison plus a margin, then the day is gone. */
export const TRAFFIC_METRICS_RETENTION_SECONDS = 400 * 24 * 60 * 60;

/** Visits to a local profile per UTC day. `oxy_user_id` is the visited account. */
export const profileDailyMetrics = pgTable(
  'profile_daily_metrics',
  {
    oxyUserId: text().notNull(),
    day: date().notNull(),
    visits: integer().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.oxyUserId, t.day] }),
    check('profile_daily_metrics_nonnegative', sql`${t.visits} >= 0`),
    // The expiry sweep's range predicate; the primary key leads with the account.
    index('profile_daily_metrics_day_idx').on(t.day),
  ],
);

/**
 * Per local post per UTC day: clicks on links in its text or link card, and
 * visits to its author's profile that started from the post.
 */
export const postDailyLinkMetrics = pgTable(
  'post_daily_link_metrics',
  {
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    day: date().notNull(),
    linkClicks: integer().notNull().default(0),
    profileVisits: integer().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.day] }),
    check(
      'post_daily_link_metrics_nonnegative',
      sql`${t.linkClicks} >= 0 and ${t.profileVisits} >= 0`,
    ),
    index('post_daily_link_metrics_day_idx').on(t.day),
  ],
);
