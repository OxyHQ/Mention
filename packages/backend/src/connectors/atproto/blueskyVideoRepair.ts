import { createHash } from 'node:crypto';
import { isBlockedMediaOrigin } from '../shared/blockedMediaHost';
import { ATPROTO_BLOB_PATH, ATPROTO_ENABLED, isDid, POST_COLLECTION } from './constants';
import {
  claimCachedBlueskyVideo,
  lookupMediaCacheRow,
} from '../../db/federation/mediaCacheRepository';
import { enqueueFederatedMediaDeletions } from '../../db/federation/mediaDeletionRepository';
import type { PostRecord } from '../../db/posts/postRecord';
import {
  findBlueskyVideoRepairTarget,
  replaceBlueskyVideoWithDurableFile,
} from '../../db/posts/blueskyVideoRepairRepository';
import { trackBackgroundWork } from '../../runtime/backgroundWork';
import { logger } from '../../utils/logger';
import { createRedisLock } from '../../utils/redisLock';
import { enqueueMediaMetadataEnrich } from '../../services/media/mediaMetadataEnrichJob';
import { persistRemoteMediaForFederatedOwnerDetailed } from '../../services/media/mediaCache/cacheWorker';
import { MEDIA_CACHE_MAX_VIDEO_BYTES, MS_PER_DAY } from '../../services/media/mediaCache/constants';
import {
  cachedMediaCdnUrl,
  isMediaCacheEnabled,
} from '../../services/media/mediaCache/oxyMediaStore';

const RECENT_ACCESS_MS = 10 * MS_PER_DAY;
// The empty scan checks ten days of cache entries. Two empty claims on
// this worker can space out background sweeps. On-view repair, imports
// and pending downloads have independent schedules.
const IDLE_SWEEP_MS = 4 * 60_000;
let lastEmptySweep: number | undefined;
let nextSweep = 0;
const REPAIR_COOLDOWN_MS = 60 * 60 * 1000;
const VIEW_COPY_SPACING_MS = 30 * 1000;
const SOURCE_LEASE_PREFIX = 'bluesky-video-repair:v2';
const MP4_DOWNLOAD_POLICY = {
  allowedContentTypePrefixes: ['video/mp4'],
  maxBytes: MEDIA_CACHE_MAX_VIDEO_BYTES,
};

const repairLock = createRedisLock();
let viewRepairInFlight = false;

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
  if (now.getTime() < nextSweep) return;
  const cached = await claimCachedBlueskyVideo({
    blobPath: ATPROTO_BLOB_PATH,
    viewedSince: new Date(now.getTime() - RECENT_ACCESS_MS),
    now,
    retryAfter: new Date(now.getTime() + REPAIR_COOLDOWN_MS),
    maxBytes: MEDIA_CACHE_MAX_VIDEO_BYTES,
  });
  if (!cached) {
    if (lastEmptySweep !== undefined && now.getTime() - lastEmptySweep <= 2 * IDLE_SWEEP_MS) {
      nextSweep = now.getTime() + IDLE_SWEEP_MS;
    }
    lastEmptySweep = now.getTime();
    return;
  }
  lastEmptySweep = undefined;
  nextSweep = 0;
  const lease = await claimSource(cached.remoteUrl);
  // The cache claim provides a database cooldown when Redis is unavailable.
  if (lease.status !== 'held') await repairVideo(cached.remoteUrl, cached.oxyFileId);
}

function claimSource(remoteUrl: string) {
  const digest = createHash('sha256').update(remoteUrl).digest('hex');
  return repairLock.tryAcquire(`${SOURCE_LEASE_PREFIX}:${digest}`, REPAIR_COOLDOWN_MS);
}

/**
 * A requested legacy post can recover even if no temporary cache row exists.
 * The response never waits for media I/O.
 */
export function repairBlueskyVideoOnView(
  post: Pick<PostRecord, 'id' | 'status' | 'visibility' | 'federation' | 'content'>,
): void {
  if (
    !ATPROTO_ENABLED ||
    !isMediaCacheEnabled() ||
    viewRepairInFlight ||
    post.status !== 'published' ||
    post.visibility !== 'public' ||
    !post.federation?.activityId?.startsWith('at://')
  ) {
    return;
  }
  const video = post.content.media?.find(
    (item) =>
      item.type === 'video' &&
      !item.withheld &&
      item.cachedFromFederation === undefined &&
      item.id.startsWith('https://'),
  );
  if (!video) return;
  const source = blueskyVideoSource(video.id);
  if (
    !source ||
    post.federation.actorUri !== source.did ||
    !post.federation.activityId.startsWith(`at://${source.did}/${POST_COLLECTION}/`)
  ) {
    return;
  }

  viewRepairInFlight = true;
  const repair = (async () => {
    const lease = await claimSource(video.id);
    if (lease.status !== 'acquired') return;
    const budget = await repairLock.tryAcquire(
      `${SOURCE_LEASE_PREFIX}:view-budget`,
      VIEW_COPY_SPACING_MS,
    );
    if (budget.status !== 'acquired') {
      await lease.release();
      return;
    }
    const cached = await lookupMediaCacheRow(video.id);
    const cachedId =
      cached?.state === 'cached' && cached.contentType === 'video/mp4'
        ? cached.oxyFileId
        : undefined;
    await repairVideo(video.id, cachedId, post.id);
  })()
    .catch((error: unknown) => {
      logger.warn('[Atproto] Requested video repair failed', { postId: post.id, error });
    })
    .finally(() => {
      viewRepairInFlight = false;
    });
  trackBackgroundWork(repair);
}

async function repairVideo(remoteUrl: string, cachedId?: string, postId?: string): Promise<void> {
  const source = blueskyVideoSource(remoteUrl);
  if (!source || isBlockedMediaOrigin(remoteUrl)) return;
  const target = await findBlueskyVideoRepairTarget(remoteUrl, source.did, postId);
  if (!target) return;
  const metadata = {
    remoteHost: source.hostname,
    activityId: target.activityId,
    actorUri: source.did,
    mediaType: 'video',
  };
  const persist = (url: string) =>
    persistRemoteMediaForFederatedOwnerDetailed(
      url,
      target.ownerOxyUserId,
      metadata,
      MP4_DOWNLOAD_POLICY,
    );
  let result = await persist(cachedId ? cachedMediaCdnUrl(cachedId) : remoteUrl);
  if (
    cachedId &&
    !result.ok &&
    result.reason === 'upstream-error' &&
    (result.status === undefined || result.status >= 500)
  ) {
    result = await persist(remoteUrl);
  }
  if (!result.ok) {
    logger.info('[Atproto] Video repair deferred', {
      postId: target.postId,
      reason: result.reason,
    });
    return;
  }

  let replaced = false;
  try {
    replaced = await replaceBlueskyVideoWithDurableFile(
      target,
      remoteUrl,
      source.did,
      result.media,
    );
  } finally {
    // An edit or deletion may win the race. The deletion outbox checks for any
    // remaining holders, including another post using the same deduplicated file.
    if (!replaced) await enqueueFederatedMediaDeletions([result.media.oxyFileId]);
  }
  if (!replaced) return;

  logger.info('[Atproto] Synchronized Bluesky video with Oxy', { postId: target.postId });
  await enqueueMediaMetadataEnrich(target.postId).catch((error: unknown) => {
    logger.warn('[MediaCache] Could not queue repaired video metadata', {
      postId: target.postId,
      reason: error instanceof Error ? error.message : 'unknown',
    });
  });
}
