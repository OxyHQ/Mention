import { and, eq, isNotNull, isNull, not, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { getDb } from '../../db/postgres';
import { postFilms } from '../../db/schema/films';
import {
  postAttachments,
  postContentVariants,
  postMedia,
  postVariantMedia,
} from '../../db/schema/postContent';
import { postEquivalenceMembers, posts } from '../../db/schema/posts';
import { notCatalogPostSql } from './catalogPost';

/**
 * Bind an original, still-servable upload to its local post and author. A catalog title may
 * have a public mirror, and its file may also occur on another post. Neither the film's
 * publication status nor the reader's right to play it changes its download restrictions.
 */
export async function isDownloadableVideo(postId: string, fileId: string, ownerId: string) {
  const db = getDb();
  const one = { found: sql<number>`1` };
  const catalog = or(not(notCatalogPostSql()), isNotNull(postFilms.postId));
  const member = alias(postEquivalenceMembers, 'member');
  const sibling = alias(postEquivalenceMembers, 'sibling');
  const [video] = await db
    .select(one)
    .from(posts)
    .innerJoin(postMedia, eq(postMedia.postId, posts.id))
    .where(
      and(
        eq(posts.id, postId),
        eq(posts.oxyUserId, ownerId),
        eq(posts.status, 'published'),
        eq(posts.visibility, 'public'),
        notCatalogPostSql(),
        isNull(posts.repostOf),
        isNull(posts.federationActivityId),
        isNull(posts.federationActorUri),
        isNull(posts.federationUrl),
        eq(postMedia.mediaId, fileId),
        eq(postMedia.type, 'video'),
        isNull(postMedia.withheld),
        isNull(postMedia.remoteUrl),
        sql`${postMedia.cachedFromFederation} is not true`,
        notExists(
          db
            .select(one)
            .from(postFilms)
            .where(
              or(
                eq(postFilms.postId, postId),
                eq(postFilms.videoFileId, fileId),
                eq(postFilms.trailerFileId, fileId),
              ),
            ),
        ),
        notExists(
          db
            .select(one)
            .from(member)
            .innerJoin(sibling, eq(sibling.clusterId, member.clusterId))
            .innerJoin(posts, eq(posts.id, sibling.postId))
            .leftJoin(postFilms, eq(postFilms.postId, posts.id))
            .where(and(eq(member.postId, postId), catalog)),
        ),
        notExists(
          db
            .select(one)
            .from(postMedia)
            .innerJoin(posts, eq(posts.id, postMedia.postId))
            .leftJoin(postFilms, eq(postFilms.postId, posts.id))
            .where(and(eq(postMedia.mediaId, fileId), catalog)),
        ),
        notExists(
          db
            .select(one)
            .from(postVariantMedia)
            .innerJoin(postContentVariants, eq(postContentVariants.id, postVariantMedia.variantId))
            .innerJoin(posts, eq(posts.id, postContentVariants.postId))
            .leftJoin(postFilms, eq(postFilms.postId, posts.id))
            .where(and(eq(postVariantMedia.mediaId, fileId), catalog)),
        ),
        // Start with the small catalog. Attachments are indexed by post, not file id.
        notExists(
          db
            .select(one)
            .from(postFilms)
            .innerJoin(postAttachments, eq(postAttachments.postId, postFilms.postId))
            .where(eq(postAttachments.attachmentId, fileId)),
        ),
      ),
    )
    .limit(1);
  return !!video;
}
