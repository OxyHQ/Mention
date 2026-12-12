/**
 * A synced post's media held by its remote URL, and the one write that makes an
 * item native: the post points at the Oxy file that now holds its bytes, like
 * a post written here (`post_media.media_id` is the file id, `remote_url` keeps
 * where it came from, `cached_from_federation` is true).
 *
 * Remote media is found through `post_media_media_id_idx`: an Oxy file id is a
 * uuid or an ObjectId (hex), never `http…`, so every remote item sorts in
 * {@link REMOTE_MEDIA_LOW}..{@link REMOTE_MEDIA_HIGH} and nothing else does.
 */

import type { MediaItem } from '@mention/shared-types';
import { and, asc, eq, gt, gte, inArray, isNotNull, like, lt } from 'drizzle-orm';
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
import type { PostRecord } from './postRecord';
import { loadPostRecord, lockPostContent } from './postRepository';

const REMOTE_MEDIA_LOW = 'http';
const REMOTE_MEDIA_HIGH = 'httq';

/** A file Oxy now holds for one remote item. */
export interface DurableMediaFile {
  oxyFileId: string;
  contentType: string;
  sizeBytes: number;
}

/** One remote item a post shows, in `media_id` order. */
export interface RemotePostMediaRow {
  postId: string;
  mediaId: string;
  type: string;
}

/**
 * The next `limit` remote items after `afterMediaId` (exclusive), in `media_id`
 * order. Items of one post are not adjacent; a caller that copies a whole post
 * at once finds its other items gone by the time it reaches them.
 */
export async function pageRemotePostMedia(
  afterMediaId: string | undefined,
  limit: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<RemotePostMediaRow[]> {
  return db
    .select({ postId: postMedia.postId, mediaId: postMedia.mediaId, type: postMedia.type })
    .from(postMedia)
    .where(
      and(
        afterMediaId === undefined
          ? gte(postMedia.mediaId, REMOTE_MEDIA_LOW)
          : gt(postMedia.mediaId, afterMediaId),
        lt(postMedia.mediaId, REMOTE_MEDIA_HIGH),
        like(postMedia.mediaId, 'http%'),
      ),
    )
    .orderBy(asc(postMedia.mediaId), asc(postMedia.postId))
    .limit(limit);
}

/** Posts showing `remoteUrl` as an item, at most `limit` (the `media_id` indexes). */
export async function findPostsShowingRemoteMedia(
  remoteUrl: string,
  limit: number,
  db: DatabaseOrTransaction = getDb(),
): Promise<string[]> {
  const [shared, localized] = await Promise.all([
    db
      .selectDistinct({ postId: postMedia.postId })
      .from(postMedia)
      .where(eq(postMedia.mediaId, remoteUrl))
      .limit(limit),
    db
      .selectDistinct({ postId: postContentVariants.postId })
      .from(postVariantMedia)
      .innerJoin(postContentVariants, eq(postContentVariants.id, postVariantMedia.variantId))
      .where(eq(postVariantMedia.mediaId, remoteUrl))
      .limit(limit),
  ]);
  return [...new Set([...shared, ...localized].map((row) => row.postId))].slice(0, limit);
}

/** Whose Oxy namespace a synced post's files belong in: its federated author's. */
export interface RemoteMediaOwner {
  ownerOxyUserId: string;
  actorUri: string;
  protocol: string;
  activityId?: string;
}

/**
 * The federated author a post's media is copied for: the actor that delivered
 * it, when it is that actor's Oxy account that owns the post. `undefined` for a
 * post written here, or one whose author has no Oxy account.
 */
export async function findRemoteMediaOwner(
  post: Pick<PostRecord, 'oxyUserId' | 'federation'>,
  db: DatabaseOrTransaction = getDb(),
): Promise<RemoteMediaOwner | undefined> {
  const actorUri = post.federation?.actorUri;
  if (!actorUri || !post.oxyUserId) return undefined;
  const [actor] = await db
    .select({ protocol: federatedActors.protocol })
    .from(federatedActors)
    .where(and(eq(federatedActors.uri, actorUri), eq(federatedActors.oxyUserId, post.oxyUserId)))
    .limit(1);
  if (!actor) return undefined;
  return {
    ownerOxyUserId: post.oxyUserId,
    actorUri,
    protocol: actor.protocol,
    activityId: post.federation?.activityId,
  };
}

/** Every item of a post, the primary list's and each rendition's. */
export function postMediaItems(post: Pick<PostRecord, 'content'>): MediaItem[] {
  const { media = [], variants = [] } = post.content;
  return [...media, ...variants.flatMap((variant) => variant.media ?? [])];
}

/**
 * Point every reference of `postId` to `remoteUrl` at `file`, in one
 * transaction under the post's content lock. `false`, changing nothing, when
 * the post no longer shows that URL as a remote item of one type, when the
 * localized alt texts would collide, or when Oxy withdrew or is deleting the
 * file. `eligible` is a caller's own recheck, run first under the same lock.
 */
export async function replaceRemoteMediaWithDurableFile(
  postId: string,
  remoteUrl: string,
  file: DurableMediaFile,
  eligible?: (tx: DatabaseOrTransaction) => Promise<boolean>,
): Promise<boolean> {
  const { oxyFileId, contentType, sizeBytes } = file;
  const replaced = await getDb().transaction(async (tx) => {
    await lockPostContent(tx, postId);
    if (eligible && !(await eligible(tx))) return false;

    const post = await loadPostRecord(postId, tx);
    if (!post) return false;
    const { variants = [] } = post.content;
    const items = postMediaItems(post).filter((item) => item.id === remoteUrl);
    const type = items[0]?.type;
    // A post that uses the same ref under conflicting types, or would localize two
    // refs under one alt key, keeps its graph as it is.
    if (
      !type ||
      items.some(
        (item) => item.type !== type || item.cachedFromFederation === true || item.withheld,
      ) ||
      variants.some(
        (variant) =>
          variant.alt &&
          Object.hasOwn(variant.alt, remoteUrl) &&
          Object.hasOwn(variant.alt, oxyFileId),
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
    const localized = await tx
      .update(postVariantMedia)
      .set(replacement)
      .where(
        and(
          inArray(postVariantMedia.variantId, variantsOfPost),
          eq(postVariantMedia.mediaId, remoteUrl),
        ),
      )
      .returning({ id: postVariantMedia.id });
    if (shared.length === 0 && localized.length === 0) return false;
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

/** Whether `postId` still has the federated author it was copied for. */
export function stillOwnedBy(postId: string, owner: RemoteMediaOwner) {
  return async (tx: DatabaseOrTransaction): Promise<boolean> => {
    const [row] = await tx
      .select({ id: posts.id })
      .from(posts)
      .where(
        and(
          eq(posts.id, postId),
          eq(posts.oxyUserId, owner.ownerOxyUserId),
          eq(posts.federationActorUri, owner.actorUri),
        ),
      )
      .limit(1);
    return row !== undefined;
  };
}
