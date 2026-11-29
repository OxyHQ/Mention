/**
 * Remove EVERY like or bookmark one account left, and take each off the counter of
 * the post it was counted on — for the runs that destroy an account's engagement
 * wholesale (account erasure, channel deletion). One relationship at a time is
 * `PostEngagementCommandService`.
 *
 * Each batch is ONE statement: a data-modifying CTE commits the delete and the
 * decrement together, so a crash cannot leave a row deleted and still counted,
 * and a retry, which finds the row gone, cannot count it twice. `greatest(0, …)`
 * matches the live unlike path, so a counter that already lags cannot go negative.
 */

import { sql } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { bookmarks, likes } from '../../db/schema/engagement';
import { posts } from '../../db/schema/posts';

async function inBatches(
  batchSize: number,
  batch: () => Promise<{ removed: number } | undefined>,
): Promise<number> {
  let total = 0;
  for (;;) {
    const removed = Number((await batch())?.removed ?? 0);
    total += removed;
    if (removed < batchSize) return total;
  }
}

/** `likes` → `stats_likes_count` and, for the downvotes, `stats_downvotes_count`. */
export function removeAccountLikes(oxyUserId: string, batchSize: number): Promise<number> {
  return inBatches(batchSize, async () => {
    const [row] = await getDb().execute<{ removed: number }>(sql`
      with gone as (
        delete from ${likes}
        where id in (select id from ${likes} where user_id = ${oxyUserId} limit ${batchSize})
        returning post_id, value
      ), agg as (
        select post_id,
               count(*) filter (where value = 1)::int as up,
               count(*) filter (where value = -1)::int as down
        from gone group by post_id
      ), repaired as (
        update ${posts}
        set stats_likes_count = greatest(0, ${posts}.stats_likes_count - agg.up),
            stats_downvotes_count = greatest(0, ${posts}.stats_downvotes_count - agg.down)
        from agg where ${posts}.id = agg.post_id
        returning 1
      )
      select (select count(*) from gone)::int as removed
    `);
    return row;
  });
}

/** The same shape for saves: `bookmarks` → `posts.stats_saves_count`. */
export function removeAccountBookmarks(oxyUserId: string, batchSize: number): Promise<number> {
  return inBatches(batchSize, async () => {
    const [row] = await getDb().execute<{ removed: number }>(sql`
      with gone as (
        delete from ${bookmarks}
        where id in (select id from ${bookmarks} where user_id = ${oxyUserId} limit ${batchSize})
        returning post_id
      ), agg as (
        select post_id, count(*)::int as saves from gone group by post_id
      ), repaired as (
        update ${posts}
        set stats_saves_count = greatest(0, ${posts}.stats_saves_count - agg.saves)
        from agg where ${posts}.id = agg.post_id
        returning 1
      )
      select (select count(*) from gone)::int as removed
    `);
    return row;
  });
}
