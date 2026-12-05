import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceAssetMetadata } from '@oxy.so/core';
import { config } from '../../config';
import { hasMentionPlus } from '../../services/accounts/mentionPlusAccess';
import {
  requireMentionPlus,
  requireMentionScheduling,
} from '../../services/accounts/mentionPlusFeatures';
import { mediaMetadataService } from '../../services/media/MediaMetadataService';
import { assertPostVideoLimits } from '../../services/posts/access/postVideoLimits';

vi.mock('../../services/accounts/mentionPlusAccess', () => ({ hasMentionPlus: vi.fn() }));
vi.mock('../../services/media/MediaMetadataService', () => ({
  mediaMetadataService: { resolveOxyAssets: vi.fn() },
}));

const viewer = { user: { id: 'viewer' } };
const video = { id: 'video-id', type: 'video' as const };
const content = { media: [video] };

function probe(asset: Partial<ServiceAssetMetadata> = {}) {
  vi.mocked(mediaMetadataService.resolveOxyAssets).mockResolvedValue(
    new Map([
      [
        video.id,
        {
          id: video.id,
          sha256: '',
          mime: 'video/mp4',
          size: 2_000,
          status: 'active',
          durationSec: 180,
          width: 720,
          height: 1280,
          ...asset,
        },
      ],
    ]),
  );
}

describe('Mention Plus feature enforcement', () => {
  beforeEach(() => {
    config.insights.plusRequired = true;
    config.insights.officialAccountIds.clear();
    vi.resetAllMocks();
    vi.mocked(hasMentionPlus).mockResolvedValue(false);
    probe();
  });

  it('leaves legacy behavior in place with enforcement off', async () => {
    config.insights.plusRequired = false;
    await requireMentionScheduling(viewer);
    await assertPostVideoLimits(viewer, [content]);
    expect(hasMentionPlus).not.toHaveBeenCalled();
    expect(mediaMetadataService.resolveOxyAssets).not.toHaveBeenCalled();
  });

  it('exempts verified official accounts from scheduling and keeps other Plus checks in place', async () => {
    config.insights.officialAccountIds.add('viewer');
    await expect(requireMentionScheduling(viewer)).resolves.toBeUndefined();
    expect(hasMentionPlus).not.toHaveBeenCalled();
    await expect(requireMentionPlus(viewer, 'Plus required')).rejects.toMatchObject({
      statusCode: 403,
      code: 'MENTION_PLUS_REQUIRED',
    });
    expect(hasMentionPlus).toHaveBeenCalledWith({ accountId: 'viewer' });
    const otherViewer = { user: { id: 'other' }, headers: { 'x-oxy-user-id': 'viewer' } };
    await expect(requireMentionScheduling(otherViewer)).rejects.toMatchObject({ statusCode: 403 });
    vi.mocked(hasMentionPlus).mockResolvedValue(true);
    await expect(requireMentionScheduling(otherViewer)).resolves.toBeUndefined();
  });

  it('keeps standard video free, including portrait video at the limit', async () => {
    await expect(assertPostVideoLimits(viewer, [content])).resolves.toBeUndefined();
    expect(hasMentionPlus).not.toHaveBeenCalled();
  });

  it('checks Oxy metadata even for a video sent as an image in a language variant', async () => {
    probe({ durationSec: 1200, width: 1920, height: 1080 });
    const localized = {
      variants: [
        {
          source: 'author' as const,
          tag: 'es',
          text: '',
          media: [{ ...video, type: 'image' as const }],
        },
      ],
    };
    await expect(assertPostVideoLimits(viewer, [localized])).rejects.toMatchObject({
      statusCode: 403,
      code: 'MENTION_PLUS_REQUIRED',
    });
    vi.mocked(hasMentionPlus).mockResolvedValue(true);
    await expect(assertPostVideoLimits(viewer, [localized])).resolves.toBeUndefined();
  });

  it('handles video still being processed and enforces the upper limit for Plus', async () => {
    probe({ durationSec: undefined });
    await expect(assertPostVideoLimits(viewer, [content])).rejects.toMatchObject({
      statusCode: 409,
      code: 'VIDEO_PROCESSING',
    });
    probe({ durationSec: 1201 });
    vi.mocked(hasMentionPlus).mockResolvedValue(true);
    await expect(assertPostVideoLimits(viewer, [content])).rejects.toMatchObject({
      statusCode: 422,
      code: 'VIDEO_LIMIT_EXCEEDED',
    });
  });

  it('keeps legacy attachments on published posts when editing their text', async () => {
    probe({ durationSec: 1201 });
    await expect(assertPostVideoLimits(viewer, [content], content)).resolves.toBeUndefined();
    expect(mediaMetadataService.resolveOxyAssets).not.toHaveBeenCalled();
  });
});
