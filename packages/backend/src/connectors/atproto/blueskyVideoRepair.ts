import { isBlockedMediaOrigin } from '../shared/blockedMediaHost';
import { ATPROTO_BLOB_PATH, ATPROTO_ENABLED, isDid } from './constants';
import { claimCachedBlueskyVideo } from '../../db/federation/mediaCacheRepository';
import { enqueueFederatedMediaDeletions } from '../../db/federation/mediaDeletionRepository';
import {
  findBlueskyVideoRepairTarget,
  replaceBlueskyVideoWithDurableFile,
} from '../../db/posts/blueskyVideoRepairRepository';
import { logger } from '../../utils/logger';
import { enqueueMediaMetadataEnrich } from '../../services/media/mediaMetadataEnrichJob';
import { persistRemoteMediaForFederatedOwnerDetailed } from '../../services/media/mediaCache/cacheWorker';
import {
  MEDIA_REPAIR_MAX_VIDEO_BYTES,
  MS_PER_DAY,
} from '../../services/media/mediaCache/constants';
import {
  cachedMediaCdnUrl,
  isMediaCacheEnabled,
} from '../../services/media/mediaCache/oxyMediaStore';

const RECENT_ACCESS_MS = 3 * MS_PER_DAY;
const REPAIR_COOLDOWN_MS = MS_PER_DAY;
const MP4_DOWNLOAD_POLICY = {
  allowedContentTypePrefixes: ['video/mp4'],
  maxBytes: MEDIA_REPAIR_MAX_VIDEO_BYTES,
};

/** The native connector's public, content-addressed PDS URL for a video. */
function blueskyVideoSource(raw: string): { did: string; hostname: string } | null {
  try {
    const url = new URL(raw);
    const did = url.searchParams.get('did');
    const cid = url.searchParams.get('cid');
    if (
      url.protocol !== 'https:' ||
      url.pathname !== ATPROTO_BLOB_PATH ||
      url.username ||
      url.password ||
      url.hash ||
      !did ||
      !isDid(did) ||
      !cid ||
      !/^b[a-z2-7]+$/.test(cid)
    ) {
      return null;
    }
    url.search = '';
    url.searchParams.set('did', did);
    url.searchParams.set('cid', cid);
    return url.href === raw ? { did, hostname: url.hostname } : null;
  } catch {
    return null;
  }
}

/**
 * Rehost one already cached public Bluesky video on a worker tick. Copy the
 * bytes viewers already get from our CDN to a durable file in the post
 * author's existing Oxy namespace, so the hot path never waits for this copy
 * or reaches back to the author's PDS.
 */
export async function runBlueskyVideoRepairOnce(): Promise<void> {
  if (!ATPROTO_ENABLED || !isMediaCacheEnabled()) return;
  const now = new Date();
  const cached = await claimCachedBlueskyVideo({
    blobPath: ATPROTO_BLOB_PATH,
    viewedSince: new Date(now.getTime() - RECENT_ACCESS_MS),
    now,
    retryAfter: new Date(now.getTime() + REPAIR_COOLDOWN_MS),
    maxBytes: MEDIA_REPAIR_MAX_VIDEO_BYTES,
  });
  if (!cached) return;
  const source = blueskyVideoSource(cached.remoteUrl);
  if (!source || isBlockedMediaOrigin(cached.remoteUrl)) return;

  const target = await findBlueskyVideoRepairTarget(cached.remoteUrl, source.did);
  if (!target) return;
  const result = await persistRemoteMediaForFederatedOwnerDetailed(
    cachedMediaCdnUrl(cached.oxyFileId),
    target.ownerOxyUserId,
    {
      remoteHost: source.hostname,
      activityId: target.activityId,
      actorUri: source.did,
      mediaType: 'video',
    },
    MP4_DOWNLOAD_POLICY,
  );
  if (!result.ok) return;

  let replaced = false;
  try {
    replaced = await replaceBlueskyVideoWithDurableFile(
      target,
      cached.remoteUrl,
      source.did,
      result.media,
    );
  } finally {
    // An edit or deletion may win the race. The deletion outbox checks for any
    // remaining holders, including another post using the same deduplicated file.
    if (!replaced) await enqueueFederatedMediaDeletions([result.media.oxyFileId]);
  }
  if (!replaced) return;

  logger.info('[MediaCache] Repaired cached Bluesky video', { postId: target.postId });
  await enqueueMediaMetadataEnrich(target.postId).catch((error: unknown) => {
    logger.warn('[MediaCache] Could not queue repaired video metadata', {
      postId: target.postId,
      reason: error instanceof Error ? error.message : 'unknown',
    });
  });
}
