import { and, eq, type SQL } from 'drizzle-orm';
import { eligibleBlueskyVideoHolders } from '../federation/mediaCacheRepository';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import { federatedActors } from '../schema/federation';
import { postMedia } from '../schema/postContent';
import { posts } from '../schema/posts';
import { loadPostRecord } from './postRepository';
import {
  type DurableMediaFile,
  postMediaItems,
  replaceRemoteMediaWithDurableFile,
} from './remotePostMediaRepository';

export interface BlueskyVideoRepairTarget {
  postId: string;
  ownerOxyUserId: string;
  activityId: string;
}

function repairTargetQuery(
  db: DatabaseOrTransaction,
  remoteUrl: string,
  actorDid: string,
  target?: SQL,
) {
  return eligibleBlueskyVideoHolders(
    db,
    remoteUrl,
    and(eq(posts.federationActorUri, actorDid), target),
  ).limit(1);
}

/** Find a holder of an exact PDS blob reference through the `post_media.media_id` index. */
export async function findBlueskyVideoRepairTarget(
  remoteUrl: string,
  actorDid: string,
  postId?: string,
): Promise<BlueskyVideoRepairTarget | null> {
  const [row] = await repairTargetQuery(
    getDb(),
    remoteUrl,
    actorDid,
    postId !== undefined ? eq(posts.id, postId) : undefined,
  );
  return row?.ownerOxyUserId && row.activityId
    ? { postId: row.postId, ownerOxyUserId: row.ownerOxyUserId, activityId: row.activityId }
    : null;
}

/** Recheck the post and its owner after upload, then replace all of its pointers to these bytes. */
export async function replaceBlueskyVideoWithDurableFile(
  target: BlueskyVideoRepairTarget,
  remoteUrl: string,
  actorDid: string,
  file: DurableMediaFile,
): Promise<boolean> {
  const { postId } = target;
  return replaceRemoteMediaWithDurableFile(postId, remoteUrl, file, async (tx) => {
    const [eligible] = await repairTargetQuery(
      tx,
      remoteUrl,
      actorDid,
      and(
        eq(posts.id, postId),
        eq(posts.federationActivityId, target.activityId),
        eq(federatedActors.oxyUserId, target.ownerOxyUserId),
      ),
    ).for('update', { of: [posts, postMedia, federatedActors] });
    if (!eligible) return false;
    // Only a video this repair has never touched.
    const post = await loadPostRecord(postId, tx);
    return (
      post !== null &&
      postMediaItems(post).every(
        (item) =>
          item.id !== remoteUrl ||
          (item.type === 'video' && item.cachedFromFederation === undefined),
      )
    );
  });
}
