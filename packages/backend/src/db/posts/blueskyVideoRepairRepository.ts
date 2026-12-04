import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { invalidate as invalidatePostDetailCache } from '../../services/posts/postDetailCache';
import { findGoneFederatedMedia } from '../federation/mediaDeletionRepository';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import { federatedActors } from '../schema/federation';
import { oxyFileStates } from '../schema/oxyFiles';
import {
  postAttachments,
  postContentVariants,
  postMedia,
  postVariantAltTexts,
  postVariantMedia,
} from '../schema/postContent';
import { posts } from '../schema/posts';
import { loadPostRecord, lockPostContent } from './postRepository';

export interface BlueskyVideoRepairTarget {
  postId: string;
  ownerOxyUserId: string;
  activityId: string;
}

function repairTargetQuery(
  db: DatabaseOrTransaction,
  remoteUrl: string,
  actorDid: string,
  expected?: BlueskyVideoRepairTarget,
) {
  return db
    .select({
      postId: posts.id,
      ownerOxyUserId: federatedActors.oxyUserId,
      activityId: posts.federationActivityId,
    })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .innerJoin(
      federatedActors,
      and(
        eq(federatedActors.uri, posts.federationActorUri),
        eq(federatedActors.oxyUserId, posts.oxyUserId),
      ),
    )
    .where(
      and(
        eq(postMedia.mediaId, remoteUrl),
        eq(postMedia.type, 'video'),
        isNull(postMedia.cachedFromFederation),
        isNull(postMedia.withheld),
        eq(posts.federationActorUri, actorDid),
        eq(posts.status, 'published'),
        eq(posts.visibility, 'public'),
        sql`starts_with(${posts.federationActivityId}, ${`at://${actorDid}/app.bsky.feed.post/`})`,
        eq(federatedActors.protocol, 'atproto'),
        eq(federatedActors.suspended, false),
        eq(federatedActors.requiresSignIn, false),
        expected &&
          and(
            eq(posts.id, expected.postId),
            eq(posts.federationActivityId, expected.activityId),
            eq(federatedActors.oxyUserId, expected.ownerOxyUserId),
          ),
      ),
    )
    .limit(1);
}

/** Find a holder of an exact PDS blob reference through the `post_media.media_id` index. */
export async function findBlueskyVideoRepairTarget(
  remoteUrl: string,
  actorDid: string,
): Promise<BlueskyVideoRepairTarget | null> {
  const [row] = await repairTargetQuery(getDb(), remoteUrl, actorDid);
  return row?.ownerOxyUserId && row.activityId
    ? { postId: row.postId, ownerOxyUserId: row.ownerOxyUserId, activityId: row.activityId }
    : null;
}

/** Recheck the post and its owner after upload, then replace all of its pointers to these bytes. */
export async function replaceBlueskyVideoWithDurableFile(
  target: BlueskyVideoRepairTarget,
  remoteUrl: string,
  actorDid: string,
  file: { oxyFileId: string; contentType: string; sizeBytes: number },
): Promise<boolean> {
  const { postId } = target;
  const { oxyFileId, contentType, sizeBytes } = file;
  const replaced = await getDb().transaction(async (tx) => {
    await lockPostContent(tx, postId);
    const [eligible] = await repairTargetQuery(tx, remoteUrl, actorDid, target).for('update', {
      of: [posts, postMedia, federatedActors],
    });
    if (!eligible) return false;

    const post = await loadPostRecord(postId, tx);
    if (!post) return false;
    const { media = [], variants = [], attachments = [] } = post.content;
    const items = [...media, ...variants.flatMap((variant) => variant.media ?? [])];
    // A legacy post might use the same ref under conflicting types or localize
    // two refs that would become one alt key. Leave that graph intact.
    if (
      items.some(
        (item) =>
          item.id === remoteUrl &&
          (item.type !== 'video' || item.cachedFromFederation !== undefined || item.withheld),
      ) ||
      variants.some(
        (variant) =>
          variant.alt &&
          Object.hasOwn(variant.alt, remoteUrl) &&
          Object.hasOwn(variant.alt, oxyFileId),
      ) ||
      attachments.some(
        (item) => item.type === 'media' && item.id === remoteUrl && item.mediaType !== 'video',
      )
    ) {
      return false;
    }

    // This also takes the deletion drain's per-file lock until commit.
    if ((await findGoneFederatedMedia(tx, [oxyFileId])).size > 0) return false;
    const [withheld] = await tx
      .select({ fileId: oxyFileStates.fileId })
      .from(oxyFileStates)
      .where(and(eq(oxyFileStates.fileId, oxyFileId), isNotNull(oxyFileStates.withheld)))
      .limit(1);
    if (withheld) return false;

    const replacement = {
      mediaId: oxyFileId,
      remoteUrl,
      cachedFromFederation: true,
      mime: contentType,
      sizeBytes,
      // HLS readiness belongs to the new asset and is filled by metadata enrichment.
      hlsReadyAt: null,
    };
    const variantsOfPost = tx
      .select({ id: postContentVariants.id })
      .from(postContentVariants)
      .where(eq(postContentVariants.postId, postId));
    const shared = await tx
      .update(postMedia)
      .set(replacement)
      .where(and(eq(postMedia.postId, postId), eq(postMedia.mediaId, remoteUrl)))
      .returning({ id: postMedia.id });
    if (shared.length === 0) return false;
    await tx
      .update(postVariantMedia)
      .set(replacement)
      .where(
        and(
          inArray(postVariantMedia.variantId, variantsOfPost),
          eq(postVariantMedia.mediaId, remoteUrl),
        ),
      );
    await tx
      .update(postVariantAltTexts)
      .set({ mediaId: oxyFileId })
      .where(
        and(
          inArray(postVariantAltTexts.variantId, variantsOfPost),
          eq(postVariantAltTexts.mediaId, remoteUrl),
        ),
      );
    await tx
      .update(postAttachments)
      .set({ attachmentId: oxyFileId })
      .where(
        and(
          eq(postAttachments.postId, postId),
          eq(postAttachments.type, 'media'),
          eq(postAttachments.attachmentId, remoteUrl),
        ),
      );
    return true;
  });
  if (replaced) await invalidatePostDetailCache(postId);
  return replaced;
}
