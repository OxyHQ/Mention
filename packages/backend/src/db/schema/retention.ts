/**
 * What federated retention (`services/federation/retention/`) must remember
 * because nothing else here does.
 */

import { pgTable, text } from 'drizzle-orm/pg-core';
import { createdAt } from '@oxy.so/db';

/**
 * `post_retention_holds`: references that keep the imported posts they name for
 * good, written when somebody here does something whose own record is not kept
 * here, or does not reach the post it matters to:
 *
 *  - a community note written or drawn to rate (CrowdSource holds it);
 *  - an interaction-log entry recording an act, which expires after 90 days;
 *  - a reply that was never linked to its parent: the URI it names, so the parent
 *    is kept whenever it is found.
 *
 * A `ref` is whatever the post can be known by: its id, its activity id, its web
 * URL, its upstream post key, or (for the replies of an absent parent) the URI an
 * unlinked reply names. No foreign key: most refs are not post ids, and a hold
 * outlives the post it named without harm.
 *
 * It names no account, on purpose: CrowdSource keeps a note's writer and raters
 * anonymous, and a hold says only that somebody here touched the post.
 */
export const postRetentionHolds = pgTable('post_retention_holds', {
  ref: text().primaryKey(),
  createdAt: createdAt(),
});
