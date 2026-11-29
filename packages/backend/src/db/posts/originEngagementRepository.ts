/**
 * The writes to `post_origin_engagement.local_likes`: how many of a post's `likes`
 * rows are upvotes made on Mention, kept beside the origin's totals so the
 * displayed count needs no `count(*)` (`services/engagement/displayedEngagement.ts`).
 *
 * `posts.stats_*` are not this module's: their owners are
 * `PostEngagementCommandService` and `db/posts/postCounters.ts`.
 *
 * ## The locking, which whoever creates a row must follow
 *
 * Most posts have no row, so a like on one matches nothing here. That makes the
 * creation of a row the delicate moment: a like committing while the creator
 * counts must land in the count or in the new row, never in neither and never in
 * both. Both sides meet on the `posts` row:
 *
 *  - a writer of `likes` calls {@link moveOriginLocalLikes} AFTER it has updated
 *    that post's `stats_likes_count` in the same transaction (so it holds the
 *    row's lock), and as a statement of its own (so it reads a snapshot taken
 *    after the lock);
 *  - a creator, in one transaction, first locks the post
 *    (`select … from posts … for no key update`), then in a LATER statement
 *    counts the rows with `value = 1` and `provenance` NULL and inserts.
 *
 * Whoever takes the lock second sees what the first committed. The order is always
 * `posts` before this table, which the cascade of a post deletion follows too, so
 * it adds no deadlock. An update of an existing row's origin totals needs no lock
 * on `posts`, and must leave `local_likes` alone.
 *
 * Rows of `likes` older than `provenance` are NULL even when they mirror the
 * origin. A creator marks those `'origin'` before counting; otherwise they are
 * counted twice, and a later remote retraction takes one off here. It marks them
 * BEFORE locking the post: every writer of `likes` locks its row first and the
 * post second, so the other order can deadlock with one.
 */

import { sql } from 'drizzle-orm';
import type { Transaction } from '../postgres';
import { postOriginEngagement } from '../schema/engagement';

/** Whether one `likes` row is counted in `local_likes`: an upvote made on Mention. */
export function isLocalLike(row: { value: number; provenance: string | null }): boolean {
  return row.value === 1 && row.provenance === null;
}

/**
 * Add each delta to `local_likes` of its post, in one statement. A post with no
 * row, and a zero delta, write nothing; the count never goes below zero.
 *
 * `postId` must be unique across `moves`: an `UPDATE … FROM` applies one matching
 * source row, not their sum.
 */
export async function moveOriginLocalLikes(
  moves: ReadonlyArray<{ postId: string; delta: number }>,
  tx: Transaction,
): Promise<void> {
  const moving = moves.filter((move) => move.delta !== 0);
  if (moving.length === 0) return;
  await tx
    .update(postOriginEngagement)
    .set({ localLikes: sql`greatest(0, ${postOriginEngagement.localLikes} + d.delta)` })
    .from(
      sql`unnest(${sql.param(moving.map((move) => move.postId))}::text[], ${sql.param(moving.map((move) => move.delta))}::int[]) as d(post_id, delta)`,
    )
    .where(sql`${postOriginEngagement.postId} = d.post_id`);
}
