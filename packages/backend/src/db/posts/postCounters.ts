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
 * ## Lock order, and deadlocks
 *
 * A post is locked BEFORE the rows that count on it ({@link lockCountedTargets}),
 * so an unrepost and a delete of its original, or a reply and its parent, queue on
 * the one row instead of each holding what the other needs. That order cannot
 * cover what the foreign keys lock (`SET NULL`, `CASCADE`) nor every bulk writer,
 * so every transaction that removes posts also runs in
 * {@link inPostRemovalTransaction}, which runs it again when Postgres picks it as
 * a deadlock's victim.
 *
 * The one removal that does not pass through here is `repost_of`'s
 * `ON DELETE CASCADE`, whose target is by definition a row that is going too.
 *
 * `scripts/repairPostCounters.ts` re-derives the three from the rows, by the same
 * definition as {@link countPostRows}.
 */

import { queueObservationDeletionsOfPosts } from './clarityObservationDeletions';
import { isRepostType } from '@mention/shared-types';
import { DEADLOCK_DETECTED, type SelectedRow, sqlStateOf } from '@oxy.so/db';
import { type SQL, sql } from 'drizzle-orm';
import { sleep } from '../../utils/sleep';
import { type DatabaseOrTransaction, getDb, type Transaction } from '../postgres';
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

/** Times a transaction runs before a deadlock is reported to its caller. */
const DEADLOCK_ATTEMPTS = 8;
/** The longest wait before the next attempt grows by this much each time. */
const DEADLOCK_BACKOFF_MS = 50;

/**
 * Run `work` in a transaction, again from the start when it loses a DEADLOCK
 * (`40P01`). For every transaction that removes posts, and for the creation of a
 * `post_origin_engagement` row (`originEngagementRepository`).
 *
 * `work` must keep its effects inside the transaction: whatever it assigns
 * outside it is overwritten, never accumulated, by the attempt that commits.
 * Every other error is thrown at once. It opens the OUTERMOST transaction only:
 * retrying a savepoint would keep the locks that made the cycle.
 */
export async function inDeadlockRetriedTransaction<T>(
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await getDb().transaction(work);
    } catch (error) {
      if (attempt >= DEADLOCK_ATTEMPTS || sqlStateOf(error) !== DEADLOCK_DETECTED) throw error;
      // Jittered, so the two that collided do not come back in step.
      await sleep(Math.random() * DEADLOCK_BACKOFF_MS * attempt);
    }
  }
}

/** {@link inDeadlockRetriedTransaction}, under the name every post removal calls it by. */
export const inPostRemovalTransaction = inDeadlockRetriedTransaction;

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

  // A removal already holds these rows, locked in id order
  // ({@link lockCountedTargets}). The `UPDATE` itself promises no lock order.
  const ids = [...deltas.keys()];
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
 * Lock, in id order, the posts that the rows matching `where` count on and that
 * are not among those rows. Run it before locking the rows themselves.
 * `NO KEY UPDATE` is the lock the counter `UPDATE` takes, which a new reply's or
 * repost's foreign-key check does not wait for.
 *
 * A target that also matches `where` is left to the `DELETE`: taking this weaker
 * lock first and upgrading it would deadlock with a reply being written to it,
 * and that writer is not retried.
 */
export async function lockCountedTargets(tx: Transaction, where: SQL): Promise<void> {
  await tx.execute(sql`
    select ${posts.id} from ${posts}
    where ${posts.id} in (
      select unnest(array[${posts.parentPostId}, ${posts.repostOf}]) from ${posts} where ${where}
    ) and (${where}) is not true
    order by ${posts.id}
    for no key update
  `);
}

export interface DeletePostRowsOptions {
  /** {@link countPostRows}'s: targets this transaction deletes next. */
  leaving?: ReadonlySet<string>;
  /**
   * A cheaper predicate matching every row `where` can match, for
   * {@link lockCountedTargets} when `where` is expensive to evaluate.
   */
  among?: SQL;
}

/**
 * DELETE the posts matching `where` and take their counts back, atomically: the
 * only `DELETE` on `posts` in this app. Returns the rows it removed.
 *
 * It takes a `Transaction`, so "delete here, count later" does not typecheck; open
 * that transaction with {@link inPostRemovalTransaction}.
 * What else a removal owes (references, media, caches) is the caller's.
 */
export async function deletePostRows(
  tx: Transaction,
  where: SQL,
  { leaving, among = where }: DeletePostRowsOptions = {},
): Promise<RemovedPostRow[]> {
  await lockCountedTargets(tx, among);
  // The cards' Clarity observations go with the posts: queued here, in the deleting transaction, for
  // `ClarityObservationDeletionJob` (the cards themselves cascade with their posts).
  await queueObservationDeletionsOfPosts(tx, where);
  const removed = await tx.delete(posts).where(where).returning(REMOVED_ROW_COLUMNS);
  await countPostRows(removed, -1, tx, leaving);
  return removed;
}
