import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PostVisibility } from '@mention/shared-types';

const deps = vi.hoisted(() => ({
  claim: vi.fn(),
  blocked: vi.fn(),
  enabled: vi.fn(),
  findTarget: vi.fn(),
  persist: vi.fn(),
  replace: vi.fn(),
  discard: vi.fn(),
  enrich: vi.fn(),
  cacheRow: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
}));

vi.mock('../../config', async (importOriginal) => {
  const { config } = await importOriginal<typeof import('../../config')>();
  return { config: { ...config, atproto: { ...config.atproto, enabled: true } } };
});
vi.mock('../../connectors/shared/blockedMediaHost', () => ({ isBlockedMediaOrigin: deps.blocked }));
vi.mock('../../db/federation/mediaCacheRepository', () => ({
  claimCachedBlueskyVideo: deps.claim,
  lookupMediaCacheRow: deps.cacheRow,
}));
vi.mock('../../utils/redisLock', () => ({ createRedisLock: () => ({ tryAcquire: deps.acquire }) }));
vi.mock('../../db/federation/mediaDeletionRepository', () => ({
  enqueueFederatedMediaDeletions: deps.discard,
}));
vi.mock('../../db/posts/blueskyVideoRepairRepository', () => ({
  findBlueskyVideoRepairTarget: deps.findTarget,
  replaceBlueskyVideoWithDurableFile: deps.replace,
}));
vi.mock('../../services/media/mediaCache/cacheWorker', () => ({
  persistRemoteMediaForFederatedOwnerDetailed: deps.persist,
}));
vi.mock('../../services/media/mediaMetadataEnrichJob', () => ({
  enqueueMediaMetadataEnrich: deps.enrich,
}));
vi.mock('../../services/media/mediaCache/oxyMediaStore', () => ({
  isMediaCacheEnabled: deps.enabled,
  cachedMediaCdnUrl: (fileId: string) => `https://cloud.oxy.test/${fileId}`,
}));

import {
  repairBlueskyVideoOnView,
  runBlueskyVideoRepairOnce,
} from '../../connectors/atproto/blueskyVideoRepair';
import { MEDIA_CACHE_MAX_VIDEO_BYTES } from '../../services/media/mediaCache/constants';

const did = 'did:plc:abcdefghijklmnopqrstuvwx';
const remoteUrl =
  'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3Aabcdefghijklmnopqrstuvwx&cid=bafkreiabc';
const target = {
  postId: 'post-id',
  ownerOxyUserId: 'owner-id',
  activityId: `at://${did}/app.bsky.feed.post/video`,
};
const media = { oxyFileId: 'durable-file', contentType: 'video/mp4', sizeBytes: 500 };
const legacyPost = {
  id: target.postId,
  status: 'published',
  visibility: PostVisibility.PUBLIC,
  federation: { activityId: target.activityId, actorUri: did },
  content: { media: [{ id: remoteUrl, type: 'video' }] },
} satisfies Parameters<typeof repairBlueskyVideoOnView>[0];

beforeEach(() => {
  vi.resetAllMocks();
  deps.enabled.mockReturnValue(true);
  deps.claim.mockResolvedValue({ remoteUrl, oxyFileId: 'temporary-file' });
  deps.findTarget.mockResolvedValue(target);
  deps.persist.mockResolvedValue({ ok: true, media });
  deps.replace.mockResolvedValue(true);
  deps.enrich.mockResolvedValue(true);
  deps.cacheRow.mockResolvedValue(undefined);
  deps.acquire.mockResolvedValue({ status: 'acquired', release: deps.release });
});

describe('Bluesky durable video repair', () => {
  it('copies the exact existing Oxy asset to the authoritative owner before updating the post', async () => {
    await runBlueskyVideoRepairOnce();

    expect(deps.findTarget).toHaveBeenCalledWith(remoteUrl, did, undefined);
    expect(deps.persist).toHaveBeenCalledWith(
      'https://cloud.oxy.test/temporary-file',
      target.ownerOxyUserId,
      {
        remoteHost: 'pds.example',
        activityId: target.activityId,
        actorUri: did,
        mediaType: 'video',
      },
      { allowedContentTypePrefixes: ['video/mp4'], maxBytes: MEDIA_CACHE_MAX_VIDEO_BYTES },
    );
    expect(deps.replace).toHaveBeenCalledWith(target, remoteUrl, did, media);
    expect(deps.enrich).toHaveBeenCalledWith(target.postId);
    expect(deps.discard).not.toHaveBeenCalled();
  });

  it('skips unsigned-source lookalikes, blocked origins, and media with no current holder', async () => {
    deps.claim.mockResolvedValueOnce({ remoteUrl: `${remoteUrl}&token=extra`, oxyFileId: 'temp' });
    await runBlueskyVideoRepairOnce();
    expect(deps.findTarget).not.toHaveBeenCalled();

    deps.blocked.mockReturnValueOnce(true);
    await runBlueskyVideoRepairOnce();
    expect(deps.findTarget).not.toHaveBeenCalled();

    deps.findTarget.mockResolvedValueOnce(null);
    await runBlueskyVideoRepairOnce();
    expect(deps.persist).not.toHaveBeenCalled();
  });

  it('keeps the original reference on upload failure and releases a copy that lost its holder', async () => {
    deps.persist.mockResolvedValueOnce({ ok: false, reason: 'budget-spent' });
    await runBlueskyVideoRepairOnce();
    expect(deps.replace).not.toHaveBeenCalled();
    expect(deps.discard).not.toHaveBeenCalled();

    deps.replace.mockResolvedValueOnce(false);
    await runBlueskyVideoRepairOnce();
    expect(deps.discard).toHaveBeenCalledWith([media.oxyFileId]);
    expect(deps.enrich).not.toHaveBeenCalled();
  });

  it('synchronizes a requested legacy video from its verified PDS when there is no cache copy', async () => {
    expect(repairBlueskyVideoOnView(legacyPost)).toBeUndefined();
    expect(deps.persist).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(deps.enrich).toHaveBeenCalledWith(target.postId));
    expect(deps.findTarget).toHaveBeenCalledWith(remoteUrl, did, target.postId);
    expect(deps.persist).toHaveBeenCalledExactlyOnceWith(
      remoteUrl,
      target.ownerOxyUserId,
      expect.objectContaining({ activityId: target.activityId }),
      expect.objectContaining({ maxBytes: MEDIA_CACHE_MAX_VIDEO_BYTES }),
    );
    expect(deps.replace).toHaveBeenCalledWith(target, remoteUrl, did, media);
  });

  it('retries the verified PDS when an Oxy cache copy cannot be retrieved', async () => {
    deps.persist.mockResolvedValueOnce({ ok: false, reason: 'upstream-error', status: 503 });
    await runBlueskyVideoRepairOnce();

    expect(deps.persist.mock.calls.map(([url]) => url)).toEqual([
      'https://cloud.oxy.test/temporary-file',
      remoteUrl,
    ]);
    expect(deps.replace).toHaveBeenCalledWith(target, remoteUrl, did, media);
  });

  it('does not re-import a cached copy Oxy has stopped serving', async () => {
    deps.persist.mockResolvedValueOnce({ ok: false, reason: 'upstream-error', status: 404 });
    await runBlueskyVideoRepairOnce();
    expect(deps.persist).toHaveBeenCalledOnce();
    expect(deps.replace).not.toHaveBeenCalled();
  });

  it('spends nothing on a private view or when a public view cannot claim the copy budget', async () => {
    repairBlueskyVideoOnView({ ...legacyPost, visibility: PostVisibility.PRIVATE });
    expect(deps.acquire).not.toHaveBeenCalled();

    deps.acquire.mockResolvedValueOnce({ status: 'acquired', release: deps.release });
    deps.acquire.mockResolvedValueOnce({ status: 'held' });
    repairBlueskyVideoOnView(legacyPost);
    await vi.waitFor(() => expect(deps.release).toHaveBeenCalledOnce());
    expect(deps.cacheRow).not.toHaveBeenCalled();
    expect(deps.persist).not.toHaveBeenCalled();
  });
});

it('spaces out only repeatedly empty background sweeps and resumes on the first claim', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    deps.claim.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const start = Date.now();
    for (const minute of [0, 1, 2, 3, 4]) {
      vi.setSystemTime(start + minute * 60_000);
      await runBlueskyVideoRepairOnce();
    }
    expect(deps.claim).toHaveBeenCalledTimes(2);
    expect(deps.persist).not.toHaveBeenCalled();
    for (const minute of [5, 6]) {
      vi.setSystemTime(start + minute * 60_000);
      await runBlueskyVideoRepairOnce();
    }
    expect(deps.claim).toHaveBeenCalledTimes(4);
    expect(deps.persist).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
