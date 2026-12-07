/**
 * The reply rows a post page reads: the replies whose own pages may be indexed,
 * in thread order, and how many there are in all.
 *
 * "May be indexed" is the sitemap's row rule (`indexablePost`: public and
 * published, no content warning, an author who has not opted out of search
 * engines, and for a federated author an actor row whose origin allows it). The
 * page's reply count is this same set, so a reply that search engines cannot
 * see is never counted as one the page lists.
 */

import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { loadPostRecords } from '../../db/posts/postRepository';
import type { PostRecord } from '../../db/posts/postRecord';
import { posts } from '../../db/schema/posts';
import { userSettings } from '../../db/schema/userProfile';
import { getOrLoadPostRecords } from '../posts/postDetailCache';
import { indexablePost } from './seoSitemap';

/** A post's indexable replies: the first of them, and how many there are. */
export interface IndexableReplyRows {
  /** The first `limit` replies, in thread order (oldest first), as full records. */
  rows: PostRecord[];
  /** Every indexable reply of the post, not capped at `limit`. */
  total: number;
}

/**
 * A post's first `limit` indexable replies in thread order, and the number of
 * them in all.
 *
 * Oldest first, so a page's replies do not change when a newer one arrives. The
 * `asc nulls first` spelling is the backward scan of the chronological indexes'
 * `desc nulls last` (see `CHRONO_DESC`), so it reads them as they are.
 *
 * Read on every request, never from a cache: the ids and the count are decided
 * here, fresh; the records themselves come through the viewer-agnostic record
 * cache every post read shares, which any write to a post invalidates.
 */
export async function loadIndexableThreadReplies(
  postId: string,
  limit: number,
): Promise<IndexableReplyRows> {
  // One statement: the window counts every match before `limit` cuts them.
  const found = await getDb()
    .select({ id: posts.id, total: sql<number>`(count(*) over ())::int` })
    .from(posts)
    .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
    .where(and(eq(posts.parentPostId, postId), indexablePost()))
    .orderBy(sql`${posts.createdAt} asc nulls first`, sql`${posts.id} asc nulls first`)
    .limit(limit);
  const rows = await getOrLoadPostRecords(
    found.map((row) => row.id),
    (missing) => loadPostRecords(missing),
  );
  return { rows, total: found[0]?.total ?? 0 };
}
