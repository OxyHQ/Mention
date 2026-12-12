/**
 * `clarity_observation_deletions` — the one way a Clarity observation Mention no longer holds is forgotten there.
 * Queued in the transaction that removes its card (a post deleted, a card an edit replaced), drained by
 * `ClarityObservationDeletionJob`. See the table's docblock.
 */
import { and, asc, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import { clarityObservationDeletions, postLinkPreviews } from '../schema/postContent';
import { posts } from '../schema/posts';

/** Queue these observations for deletion in Clarity. */
export async function queueObservationDeletions(
  tx: DatabaseOrTransaction,
  observationIds: readonly string[],
): Promise<void> {
  if (observationIds.length === 0) return;
  await tx
    .insert(clarityObservationDeletions)
    .values(observationIds.map((observationId) => ({ observationId })))
    .onConflictDoNothing();
}

/** Queue the observations of every card of the posts `where` matches, before those posts are deleted. */
export async function queueObservationDeletionsOfPosts(
  tx: DatabaseOrTransaction,
  where: SQL,
): Promise<void> {
  await tx
    .insert(clarityObservationDeletions)
    .select(
      tx
        .select({
          observationId: sql<string>`${postLinkPreviews.clarityObservationId}`.as('observation_id'),
        })
        .from(postLinkPreviews)
        .where(
          and(
            isNotNull(postLinkPreviews.clarityObservationId),
            inArray(postLinkPreviews.postId, tx.select({ id: posts.id }).from(posts).where(where)),
          ),
        ),
    )
    .onConflictDoNothing();
}

/** The queued deletions to try next: the fewest tries first, then the oldest. */
export async function dueObservationDeletions(
  limit: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<string[]> {
  const rows = await db
    .select({ observationId: clarityObservationDeletions.observationId })
    .from(clarityObservationDeletions)
    .orderBy(asc(clarityObservationDeletions.attempts), asc(clarityObservationDeletions.queuedAt))
    .limit(limit);
  return rows.map((row) => row.observationId);
}

/** Clarity forgot these: they leave the queue. */
export async function settleObservationDeletions(
  observationIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  if (observationIds.length === 0) return;
  await db
    .delete(clarityObservationDeletions)
    .where(inArray(clarityObservationDeletions.observationId, [...observationIds]));
}

/** Clarity did not answer for these: they stay queued, one more try counted. */
export async function retryObservationDeletions(
  observationIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  if (observationIds.length === 0) return;
  await db
    .update(clarityObservationDeletions)
    .set({ attempts: sql`${clarityObservationDeletions.attempts} + 1` })
    .where(inArray(clarityObservationDeletions.observationId, [...observationIds]));
}
