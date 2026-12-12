/**
 * `channel_moves` — where each post of a channel that moved to Allo now lives.
 *
 * Allo's ADR 0004 §8: the owner's channel moves (not copies) to an Allo standard
 * channel. `scripts/moveChannelToAllo.ts` writes one row per post it published in
 * Allo BEFORE the post is deleted here. It is the move's record and nothing more:
 * what the apply pass already published (a rerun skips it), what the delete pass
 * may delete (only mapped posts), and the map its reports and a rollback read. No
 * request reads it: a moved post's old `/p/<id>` answers 404 like any deleted post.
 *
 * `mention_post_id` carries no foreign key to `posts` — the row exists precisely
 * to outlive the post it names, for the rollback — and
 * `allo_post_id` is Allo's key (another service). Both are classified in
 * `deferredForeignKeys.ts`.
 */

import { pgTable, text } from 'drizzle-orm/pg-core';
import { timestamptz } from '@oxy.so/db';

export const channelMoves = pgTable('channel_moves', {
  /** The Mention post that moved. */
  mentionPostId: text().primaryKey(),
  /** The Allo channel's handle, as its public URL spells it. */
  alloChannelHandle: text().notNull(),
  /** The Allo channel message the post became. */
  alloPostId: text().notNull(),
  movedAt: timestamptz().notNull().defaultNow(),
});
