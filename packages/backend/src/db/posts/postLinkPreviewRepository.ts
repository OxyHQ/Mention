import { and, asc, eq, inArray } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import { queueObservationDeletions } from './clarityObservationDeletions';
import { postLinkPreviews } from '../schema/postContent';

/**
 * `post_link_previews` — see the table's docblock. The federated ingest writes a
 * post's cards; hydration reads them as the fallback for a link Clarity has no
 * document for.
 */

export interface StoredLinkPreview {
  url: string;
  title?: string;
  description?: string;
}

/**
 * Replace every card of one post with `previews`, in order. An empty list clears
 * them: an edit that dropped the link, or its card, takes the card with it. The
 * replaced cards' Clarity observations are queued for deletion in the same
 * transaction (`clarity_observation_deletions`).
 */
export async function replacePostLinkPreviews(
  postId: string,
  previews: readonly StoredLinkPreview[],
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const write = async (tx: DatabaseOrTransaction) => {
    const gone = await tx
      .delete(postLinkPreviews)
      .where(eq(postLinkPreviews.postId, postId))
      .returning({ observationId: postLinkPreviews.clarityObservationId });
    await queueObservationDeletions(
      tx,
      gone.flatMap((row) => (row.observationId ? [row.observationId] : [])),
    );
    if (previews.length === 0) return;
    await tx.insert(postLinkPreviews).values(
      previews.map((preview, position) => ({
        postId,
        position,
        url: preview.url,
        title: preview.title ?? null,
        description: preview.description ?? null,
      })),
    );
  };
  if ('transaction' in db) await db.transaction(write);
  else await write(db);
}

/** Record the Clarity reference of one stored card, if the card is still the one that was pushed (same position, same URL). */
export async function setPostLinkPreviewObservation(
  postId: string,
  position: number,
  url: string,
  observationId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const updated = await db
    .update(postLinkPreviews)
    .set({ clarityObservationId: observationId })
    .where(
      and(
        eq(postLinkPreviews.postId, postId),
        eq(postLinkPreviews.position, position),
        eq(postLinkPreviews.url, url),
      ),
    )
    .returning({ id: postLinkPreviews.id });
  return updated.length > 0;
}

/** The stored cards of each post in `postIds`, in order. Posts with none are absent. */
export async function findPostLinkPreviews(
  postIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, StoredLinkPreview[]>> {
  const byPost = new Map<string, StoredLinkPreview[]>();
  if (postIds.length === 0) return byPost;
  const rows = await db
    .select({
      postId: postLinkPreviews.postId,
      url: postLinkPreviews.url,
      title: postLinkPreviews.title,
      description: postLinkPreviews.description,
    })
    .from(postLinkPreviews)
    .where(inArray(postLinkPreviews.postId, [...postIds]))
    .orderBy(asc(postLinkPreviews.postId), asc(postLinkPreviews.position));
  for (const row of rows) {
    const list = byPost.get(row.postId) ?? [];
    list.push({
      url: row.url,
      ...(row.title !== null ? { title: row.title } : {}),
      ...(row.description !== null ? { description: row.description } : {}),
    });
    byPost.set(row.postId, list);
  }
  return byPost;
}
