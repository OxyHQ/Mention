/**
 * THE ONE OWNER of `posts.stats_comments_count`, `stats_reposts_count` and
 * `stats_federated_reposts_count`: the three counters that count OTHER post rows.
 *
 * A row counts on its targets while it exists. So the counters move only where a
 * row appears, disappears or is re-linked, in the same transaction:
 *
 *  - insert: `postRepository.writePostRecord` ({@link countPostRows});
 *  - delete: EVERY removal of a `posts` row goes through {@link deletePostRows};
 *  - re-link: `postRepository.linkReplyToParent`.
 *
 * No caller adds or subtracts on its own. A second decrement beside the delete is
 * how a deleted reply came to count twice, and a delete that skipped one is how
 * an unrepost left the original counted forever.
 *
 * Idempotent by construction: what is subtracted comes from the rows the
 * `DELETE … RETURNING` itself removed, so a retry, or the loser of two
 * concurrent deletes, removes nothing and moves nothing.
 *
 * The one removal that does not pass through here is `repost_of`'s
 * `ON DELETE CASCADE`, whose target is by definition a row that is going too.
 *
 * `scripts/repairPostCounters.ts` re-derives the three from the rows, by the same
 * definition as {@link countPostRows}.
 */

import { isRepostType } from '@mention/shared-types';
import type { SelectedRow } from '@oxy.so/db';
import { type SQL, sql } from 'drizzle-orm';
import type { DatabaseOrTransaction, Transaction } from '../postgres';
import { posts } from '../schema/posts';

/** What decides which counters one row contributes to. */
export interface PostCounterLinks {
  isReply?: boolean | null;
  parentPostId?: string | null;
  type?: string;
  repostOf?: string | null;
  /** Present on a repost that arrived from another network: the federated subset. */
  federationActivityId?: string | null;
}

const REMOVED_ROW_COLUMNS = {
  id: posts.id,
  isReply: posts.isReply,
  parentPostId: posts.parentPostId,
  type: posts.type,
  repostOf: posts.repostOf,
  federationActivityId: posts.federationActivityId,
} as const;

export type RemovedPostRow = SelectedRow<typeof REMOVED_ROW_COLUMNS>;

/** The post a row counts on as a reply, if any. */
export function repliedPostId(row: PostCounterLinks): string | null {
  return row.isReply && row.parentPostId ? row.parentPostId : null;
}

/** The post a row counts on as a repost, if any. */
export function repostedPostId(row: PostCounterLinks): string | null {
  return row.repostOf && isRepostType(row.type) ? row.repostOf : null;
}

interface CounterDelta {
  comments: number;
  reposts: number;
  federatedReposts: number;
}

/**
 * Add (`1`) or take back (`-1`) what `rows` contribute to the posts they point
 * at, in ONE statement however many rows there are. A target that is gone matches
 * nothing; `greatest(0, …)` keeps a counter that already lags from going negative.
 *
 * `leaving` names targets the same transaction deletes next, which are not worth
 * a write.
 */
export async function countPostRows(
  rows: readonly PostCounterLinks[],
  direction: 1 | -1,
  db: DatabaseOrTransaction,
  leaving?: ReadonlySet<string>,
): Promise<void> {
  const deltas = new Map<string, CounterDelta>();
  const deltaFor = (postId: string): CounterDelta => {
    const found = deltas.get(postId);
    if (found) return found;
    const created = { comments: 0, reposts: 0, federatedReposts: 0 };
    deltas.set(postId, created);
    return created;
  };
  for (const row of rows) {
    const parent = repliedPostId(row);
    if (parent && !leaving?.has(parent)) deltaFor(parent).comments += direction;
    const original = repostedPostId(row);
    if (original && !leaving?.has(original)) {
      const delta = deltaFor(original);
      delta.reposts += direction;
      if (row.federationActivityId) delta.federatedReposts += direction;
    }
  }
  if (deltas.size === 0) return;

  // Id order, so two bulk writers lock the targets they share in the same order.
  const ids = [...deltas.keys()].sort();
  const amounts = (key: keyof CounterDelta) =>
    sql`${sql.param(ids.map((id) => deltas.get(id)?.[key] ?? 0))}::int[]`;
  await db
    .update(posts)
    .set({
      statsCommentsCount: sql`greatest(0, ${posts.statsCommentsCount} + d.comments)`,
      statsRepostsCount: sql`greatest(0, ${posts.statsRepostsCount} + d.reposts)`,
      statsFederatedRepostsCount: sql`greatest(0, ${posts.statsFederatedRepostsCount} + d.federated_reposts)`,
    })
    .from(
      sql`unnest(${sql.param(ids)}::text[], ${amounts('comments')}, ${amounts('reposts')}, ${amounts('federatedReposts')}) as d(id, comments, reposts, federated_reposts)`,
    )
    .where(sql`${posts.id} = d.id`);
}

/**
 * DELETE the posts matching `where` and take their counts back, atomically: the
 * only `DELETE` on `posts` in this app. Returns the rows it removed.
 *
 * It takes a `Transaction`, so "delete here, count later" does not typecheck.
 * What else a removal owes (references, media, caches) is the caller's.
 */
export async function deletePostRows(
  tx: Transaction,
  where: SQL,
  leaving?: ReadonlySet<string>,
): Promise<RemovedPostRow[]> {
  const removed = await tx.delete(posts).where(where).returning(REMOVED_ROW_COLUMNS);
  await countPostRows(removed, -1, tx, leaving);
  return removed;
}
