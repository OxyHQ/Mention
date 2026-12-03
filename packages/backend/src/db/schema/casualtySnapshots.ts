import { sql } from 'drizzle-orm';
import { check, date, index, integer, pgTable, text } from 'drizzle-orm/pg-core';
import { generatedId, timestamptz } from '@oxy.so/db';

/**
 * `casualty_snapshots` — the casualty figures a topic context notice states, one
 * row per snapshot taken, kept as history.
 *
 * The notice serves the LATEST row and nothing else: no figure is written in the
 * text, in code or in a file read at request time. The first row is a seed the
 * migration inserts (the OCHA figures of 18 Nov 2026); every later row is written
 * by the sync (`services/topicContext/casualtySync.ts`) from a public API.
 * Because each row carries its own `source` and date, a failed sync leaves the
 * previous row serving with ITS attribution, never another's.
 *
 * Rows are only ever inserted. A few a day at most, so no expiry entry.
 */
export const casualtySnapshots = pgTable(
  'casualty_snapshots',
  {
    id: generatedId(),
    /** Which series of figures: `gaza`. A topic names the series it states. */
    series: text().notNull(),
    /** Who supplied the figures: `ocha` (the seed) or `tech-for-palestine`. */
    source: text().notNull(),
    killed: integer().notNull(),
    /** Children among the killed. */
    children: integer().notNull(),
    injured: integer().notNull(),
    /** The day the source says the killed and injured counts describe. */
    lastUpdate: date({ mode: 'string' }).notNull(),
    /** The day the children count describes, when it differs from `lastUpdate`. */
    childrenLastUpdate: date({ mode: 'string' }),
    fetchedAt: timestamptz().notNull().defaultNow(),
    /** SHA-256 of the raw API answer; null for the seed. */
    payloadHash: text(),
  },
  (t) => [
    check(
      'casualty_snapshots_nonnegative',
      sql`${t.killed} >= 0 and ${t.children} >= 0 and ${t.injured} >= 0`,
    ),
    // "The latest snapshot of a series": the notice's read and the sync's due check.
    index('casualty_snapshots_series_latest_idx').on(
      t.series,
      t.lastUpdate.desc(),
      t.fetchedAt.desc(),
    ),
  ],
);
