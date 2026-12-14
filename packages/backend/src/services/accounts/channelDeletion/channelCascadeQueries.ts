/**
 * The three statements every cascade leg goes through.
 *
 * One chokepoint for "count it or delete it", so a dry run is read-only by
 * construction rather than by every leg remembering to be — and one place the
 * post `DELETE` that all eighteen database-performed manifest entries hang off
 * is written down.
 */

import { count, inArray, sql, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import { deletePostRows, inPostRemovalTransaction } from '../../../db/posts/postCounters';
import type { PostBatch } from './channelDeletionTargets';
import { queueIndexNow } from '../../webshell/indexNow';
import { purgePostPages } from '../../webshell/postPageEdgePurge';
import { removedPostUrls } from '../../webshell/seoSitemap';
import { findDependentPostIds } from '../../webshell/postPageDependents';
import { purgeMediaEdge } from '../../media/mediaEdgePurge';
import { remoteMediaUrlsOfPosts } from '../../../db/posts/postMediaRemoteUrls';

/** How many rows match, without touching them. */
export async function countRows(table: PgTable, where: SQL): Promise<number> {
  const [row] = await getDb().select({ n: count() }).from(table).where(where);
  return row.n;
}

/**
 * Count (dry run) or delete (live), returning the affected-row count either way.
 * The single chokepoint that keeps a dry run strictly read-only.
 */
export async function countOrDelete(table: PgTable, where: SQL, dryRun: boolean): Promise<number> {
  if (dryRun) return countRows(table, where);
  const removed = await getDb().delete(table).where(where).returning({ deleted: sql<number>`1` });
  return removed.length;
}

/**
 * Delete one batch of the channel's posts — the statement every `ON DELETE`
 * constraint in the manifest hangs off.
 *
 * By the captured id set rather than by owner, so it removes exactly what the
 * preflight cleared and the dependent legs were enumerated from: a post created
 * since the batch was read is left for the next iteration rather than deleted
 * with its dependents unswept.
 */
export async function deleteBatchPosts(batch: PostBatch, dryRun: boolean): Promise<number> {
  const ids = batch.channelPosts.map((row) => row.id);
  if (dryRun) return ids.length;
  // Read first: the delete cascades the boosts and unlinks quotes and replies.
  const dependentPageIds = await findDependentPostIds(ids);
  // Their remote media, while `post_media` (which cascades) still names it.
  const remoteMediaUrls = await remoteMediaUrlsOfPosts(ids);
  const removedUrls = await removedPostUrls(ids);
  // A channel's repost of somebody else's post comes off that original here.
  const removed = await inPostRemovalTransaction((tx) =>
    deletePostRows(tx, inArray(posts.id, ids)),
  );
  // The deleted channel's pages, and those that repeated them, leave
  // Cloudflare's edge. Never throws.
  await purgePostPages([...removed.map((row) => row.id), ...dependentPageIds], 'author_erased', {
    priority: 'sweep',
  });
  void queueIndexNow(removedUrls);
  // And their federated media, on both API hosts. Never throws.
  if (remoteMediaUrls.length > 0) {
    await purgeMediaEdge({ urls: remoteMediaUrls }, 'media_erasure', { priority: 'sweep' });
  }
  return removed.length;
}
