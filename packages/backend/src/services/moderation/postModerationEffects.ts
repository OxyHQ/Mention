import { eq } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { invalidate as invalidatePostDetailCache } from '../posts/postDetailCache';
import { purgePostPages } from '../webshell/postPageEdgePurge';
import { purgeMediaEdge } from '../media/mediaEdgePurge';
import { remoteMediaUrlsOfPosts } from '../../db/posts/postMediaRemoteUrls';
import { logger } from '../../utils/logger';

/** Derived from the column, so it cannot drift from what the CHECK accepts. */
export type PostStatus = (typeof posts.$inferSelect)['status'];

/**
 * After a moderation write to a post: the record cache every read starts from
 * (`postDetailCache`) forgets it, and its public page leaves Cloudflare's edge,
 * so a restricted post is not served from either for another five minutes.
 * Both are best-effort: the write is the enforcement, and it has happened.
 */
export async function afterPostModerated(postId: string): Promise<void> {
  await invalidatePostDetailCache(postId).catch((error: unknown) =>
    logger.warn('[Moderation] post cache eviction failed after enforcement', { error }),
  );
  await purgePostPages([postId], 'moderation');
}

/**
 * After a restrict: the post's federated media leaves Cloudflare's edge too
 * (`services/media/mediaEdgePurge.ts`), on both API hosts. Only a restrict hides
 * the media; a content warning and a restore leave it served. Best-effort like
 * the page purge: a failed read or enqueue is logged, never thrown.
 */
export async function afterPostMediaWithheld(postId: string): Promise<void> {
  try {
    const urls = await remoteMediaUrlsOfPosts([postId]);
    if (urls.length > 0) await purgeMediaEdge({ urls }, 'media_moderation');
  } catch (error) {
    logger.warn('[Moderation] media edge purge failed after enforcement', { error });
  }
}

/** The status write itself, on the caller's handle: a transaction makes it part of the caller's own. */
export async function writePostStatus(
  postId: string,
  status: PostStatus,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db.update(posts).set({ status }).where(eq(posts.id, postId));
}

/** What follows a restrict, once it is committed: the caches and the edge forget the post and its media. */
export async function afterPostRestricted(postId: string): Promise<void> {
  await afterPostModerated(postId);
  await afterPostMediaWithheld(postId);
}

/**
 * Take a post out of publication: unreadable for everyone, its data kept.
 * The one implementation of "restrict", shared by a CrowdSource decision
 * (`ModerationEnforcementService`) and an Oxy directive. The directive writes the status
 * inside its own transaction ({@link writePostStatus}) and runs {@link afterPostRestricted}
 * once that has committed; this is the two steps for a caller with no transaction.
 */
export async function restrictPost(postId: string): Promise<void> {
  await writePostStatus(postId, 'restricted');
  await afterPostRestricted(postId);
}

/** Put a restricted post back to the status it had. */
export async function restorePostTo(postId: string, status: PostStatus): Promise<void> {
  await writePostStatus(postId, status);
  await afterPostModerated(postId);
}
