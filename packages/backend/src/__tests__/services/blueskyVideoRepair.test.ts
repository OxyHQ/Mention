import { beforeEach, describe, expect, it, vi } from 'vitest';

const deps = vi.hoisted(() => ({
  claim: vi.fn(),
  blocked: vi.fn(),
  enabled: vi.fn(),
  findTarget: vi.fn(),
  persist: vi.fn(),
  replace: vi.fn(),
  discard: vi.fn(),
  enrich: vi.fn(),
}));

vi.mock('../../config', async (importOriginal) => {
  const { config } = await importOriginal<typeof import('../../config')>();
  return { config: { ...config, atproto: { ...config.atproto, enabled: true } } };
});
vi.mock('../../connectors/activitypub/constants', () => ({ isModerationBlockedUrl: deps.blocked }));
vi.mock('../../db/federation/mediaCacheRepository', () => ({
  claimCachedBlueskyVideo: deps.claim,
}));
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

import { runBlueskyVideoRepairOnce } from '../../services/media/mediaCache/blueskyVideoRepair';

const did = 'did:plc:abcdefghijklmnopqrstuvwx';
const remoteUrl =
  'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3Aabcdefghijklmnopqrstuvwx&cid=bafkreiabc';
const target = {
  postId: 'post-id',
  ownerOxyUserId: 'owner-id',
  activityId: `at://${did}/app.bsky.feed.post/video`,
};
const media = { oxyFileId: 'durable-file', contentType: 'video/mp4', sizeBytes: 500 };

beforeEach(() => {
  vi.resetAllMocks();
  deps.enabled.mockReturnValue(true);
  deps.claim.mockResolvedValue({ remoteUrl, oxyFileId: 'temporary-file' });
  deps.findTarget.mockResolvedValue(target);
  deps.persist.mockResolvedValue({ ok: true, media });
  deps.replace.mockResolvedValue(true);
  deps.enrich.mockResolvedValue(true);
});

describe('Bluesky durable video repair', () => {
  it('copies the exact existing Oxy asset to the authoritative owner before updating the post', async () => {
    await runBlueskyVideoRepairOnce();

    expect(deps.findTarget).toHaveBeenCalledWith(remoteUrl, did);
    expect(deps.persist).toHaveBeenCalledWith(
      'https://cloud.oxy.test/temporary-file',
      target.ownerOxyUserId,
      {
        remoteHost: 'pds.example',
        activityId: target.activityId,
        actorUri: did,
        mediaType: 'video',
      },
      { allowedContentTypePrefixes: ['video/mp4'], maxBytes: 16 * 1024 * 1024 },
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
});
