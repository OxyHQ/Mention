import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceAssetMetadata } from '@oxy.so/core';
import { config } from '../../config';
import { hasMentionPlus } from '../../services/accounts/mentionPlusAccess';
import {
  requireMentionPlus,
  requireMentionScheduling,
} from '../../services/accounts/mentionPlusFeatures';
import { mediaMetadataService } from '../../services/media/MediaMetadataService';
import {
  assertPostMediaLimits,
  assertStoryMediaLimits,
  hdPhotoLongEdge,
  originalPhotoGate,
} from '../../services/posts/access/postMediaLimits';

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

const image = { id: 'image-id', type: 'image' as const };
const photoPost = { media: [image] };

function probePhoto(asset: Partial<ServiceAssetMetadata> = {}) {
  vi.mocked(mediaMetadataService.resolveOxyAssets).mockResolvedValue(
    new Map([
      [
        image.id,
        {
          id: image.id,
          sha256: '',
          mime: 'image/jpeg',
          size: 2_000,
          status: 'active',
          width: hdPhotoLongEdge,
          height: 1440,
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
    await assertPostMediaLimits(viewer, [content]);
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
    await expect(assertPostMediaLimits(viewer, [content])).resolves.toBeUndefined();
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
    await expect(assertPostMediaLimits(viewer, [localized])).rejects.toMatchObject({
      statusCode: 403,
      code: 'MENTION_PLUS_REQUIRED',
    });
    vi.mocked(hasMentionPlus).mockResolvedValue(true);
    await expect(assertPostMediaLimits(viewer, [localized])).resolves.toBeUndefined();
  });

  it('handles video still being processed and enforces the upper limit for Plus', async () => {
    probe({ durationSec: undefined });
    await expect(assertPostMediaLimits(viewer, [content])).rejects.toMatchObject({
      statusCode: 409,
      code: 'VIDEO_PROCESSING',
    });
    probe({ durationSec: 1201 });
    vi.mocked(hasMentionPlus).mockResolvedValue(true);
    await expect(assertPostMediaLimits(viewer, [content])).rejects.toMatchObject({
      statusCode: 422,
      code: 'VIDEO_LIMIT_EXCEEDED',
    });
  });

  it('keeps legacy attachments on published posts when editing their text', async () => {
    probe({ durationSec: 1201 });
    await expect(assertPostMediaLimits(viewer, [content], content)).resolves.toBeUndefined();
    expect(mediaMetadataService.resolveOxyAssets).not.toHaveBeenCalled();
  });

  describe('photo upload quality', () => {
    beforeEach(() => {
      originalPhotoGate.enforced = true;
    });
    afterEach(() => {
      originalPhotoGate.enforced = false;
    });

    it('takes an original photo from anyone while the gate is off (the apps still send originals)', async () => {
      originalPhotoGate.enforced = false;
      probePhoto({ width: 6000, height: 4000 });
      await expect(assertPostMediaLimits(viewer, [photoPost])).resolves.toBeUndefined();
      await expect(assertStoryMediaLimits(viewer, [image.id])).resolves.toBeUndefined();
      expect(hasMentionPlus).not.toHaveBeenCalled();
    });

    it('refuses an original photo past the HD long edge without Plus', async () => {
      probePhoto({ width: 1440, height: hdPhotoLongEdge + 1 });
      await expect(assertPostMediaLimits(viewer, [photoPost])).rejects.toMatchObject({
        statusCode: 403,
        code: 'MENTION_PLUS_REQUIRED',
        message: 'Original-quality photos require Mention Plus.',
      });
    });

    it('keeps an HD photo at the long edge free', async () => {
      probePhoto();
      await expect(assertPostMediaLimits(viewer, [photoPost])).resolves.toBeUndefined();
      expect(hasMentionPlus).not.toHaveBeenCalled();
    });

    it('accepts an original photo from a Plus account', async () => {
      probePhoto({ width: 6000, height: 4000 });
      vi.mocked(hasMentionPlus).mockResolvedValue(true);
      await expect(assertPostMediaLimits(viewer, [photoPost])).resolves.toBeUndefined();
    });

    it('accepts an original photo with enforcement off', async () => {
      config.insights.plusRequired = false;
      probePhoto({ width: 6000, height: 4000 });
      await expect(assertPostMediaLimits(viewer, [photoPost])).resolves.toBeUndefined();
      expect(mediaMetadataService.resolveOxyAssets).not.toHaveBeenCalled();
    });

    it('lets a photo Oxy has not measured yet through', async () => {
      probePhoto({ width: undefined, height: undefined });
      await expect(assertPostMediaLimits(viewer, [photoPost])).resolves.toBeUndefined();
      expect(hasMentionPlus).not.toHaveBeenCalled();
    });

    it('holds a story and its photo layers to the same ceiling, and nothing more', async () => {
      probePhoto({ width: 6000, height: 4000 });
      await expect(assertStoryMediaLimits(viewer, [image.id])).rejects.toMatchObject({
        statusCode: 403,
        code: 'MENTION_PLUS_REQUIRED',
      });
      vi.mocked(hasMentionPlus).mockResolvedValue(true);
      await expect(assertStoryMediaLimits(viewer, [image.id])).resolves.toBeUndefined();

      // A story's video keeps having no post video limits, and an unmeasured photo passes.
      vi.mocked(hasMentionPlus).mockResolvedValue(false);
      probe({ durationSec: 1201, width: 3840, height: 2160 });
      await expect(assertStoryMediaLimits(viewer, [video.id])).resolves.toBeUndefined();
      probePhoto({ width: undefined, height: undefined });
      await expect(assertStoryMediaLimits(viewer, [image.id])).resolves.toBeUndefined();

      config.insights.plusRequired = false;
      probePhoto({ width: 6000, height: 4000 });
      await expect(assertStoryMediaLimits(viewer, [image.id])).resolves.toBeUndefined();
    });
  });
});
