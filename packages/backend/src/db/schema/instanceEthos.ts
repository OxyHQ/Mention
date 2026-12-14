/**
 * `federated_instance_ethos`: how often juries confirmed spam from one remote
 * instance, as the daily job (`services/ethos/instanceEthosJob.ts`) measured it,
 * and the ranking weight that follows. A row exists only for an instance that
 * has crossed the sample and confirmed-post minimums
 * (`MtnConfig.feed.qualitySignals.instanceEthos`); no row weighs 1.
 *
 * Names no person: a domain and counts. The job replaces the table's contents
 * each run, so it never holds an instance longer than its last measurement.
 */

import { sql } from 'drizzle-orm';
import { check, doublePrecision, integer, pgTable, text } from 'drizzle-orm/pg-core';
import { timestamptz } from '@oxy.so/db';

export const federatedInstanceEthos = pgTable(
  'federated_instance_ethos',
  {
    /** The remote instance's host, as `federated_actors.domain` spells it. */
    domain: text().primaryKey(),
    /** Posts its accounts wrote in the measured window. */
    samplePosts: integer().notNull(),
    /** Of the posts a jury confirmed as spam, scams or automation in force. */
    ruledPosts: integer().notNull(),
    /** The rank multiplier of its authors' posts, in (0, 1]. */
    weight: doublePrecision().notNull(),
    computedAt: timestamptz().notNull(),
  },
  (t) => [
    check(
      'federated_instance_ethos_counts_check',
      sql`${t.samplePosts} > 0 and ${t.ruledPosts} >= 0`,
    ),
    check('federated_instance_ethos_weight_check', sql`${t.weight} > 0 and ${t.weight} <= 1`),
  ],
);
