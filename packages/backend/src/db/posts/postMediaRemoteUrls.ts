import { inArray } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import { postMedia } from '../schema/postContent';

/** Rows read per statement, so a large erasure batch never becomes one giant `IN`. */
const POST_ID_CHUNK = 500;

const isRemote = (value: string | null | undefined): value is string =>
  typeof value === 'string' && /^https?:\/\//i.test(value);

/**
 * Every remote media URL these posts reference: what the media proxy is asked
 * for, and so what a purge of their media from Cloudflare's edge has to name.
 *
 * BOTH columns, because they hold the same URL at different points in the media
 * cache's life: `media_id` carries a raw remote URL until the cache rewrites it
 * to an Oxy file id, at which point the origin moves to `remote_url`. Reading
 * only the first would miss exactly the media that was cached.
 *
 * Read BEFORE a delete: `post_media` cascades from `posts.id`.
 */
export async function remoteMediaUrlsOfPosts(
  postIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<string[]> {
  const urls = new Set<string>();
  const ids = [...new Set(postIds)];
  for (let start = 0; start < ids.length; start += POST_ID_CHUNK) {
    const rows = await db
      .select({ mediaId: postMedia.mediaId, remoteUrl: postMedia.remoteUrl })
      .from(postMedia)
      .where(inArray(postMedia.postId, ids.slice(start, start + POST_ID_CHUNK)));
    for (const row of rows) {
      if (isRemote(row.mediaId)) urls.add(row.mediaId);
      if (isRemote(row.remoteUrl)) urls.add(row.remoteUrl);
    }
  }
  return [...urls];
}
