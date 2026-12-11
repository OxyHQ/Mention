import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ServiceAssetMetadata } from '@oxy.so/core';
import type { MediaItem } from '@mention/shared-types';
import {
  mergeMediaItem,
  patchFromApAttachment,
  readPersistedMediaFields,
  isOxyFileId,
} from '../../services/media/MediaMetadataService';

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: vi.fn(),
}));

describe('MediaMetadataService helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The whole point of the discriminator, stated as the question it asks: is
  // this a URL? Anything else is an id and gets asked about. The uuid v7 case is
  // the one that regressed — oxy-api's file ids have been uuid v7 since its
  // 2026-07-31 Postgres cutover, and a `/^[a-f0-9]{24}$/` test answered `false`
  // for every asset uploaded since, which silently disabled metadata enrichment
  // and, through the Videos lane's `width > 0 AND height > 0`, hid those videos.
  it('isOxyFileId accepts every id shape and rejects only http(s) URLs', () => {
    expect(isOxyFileId('65fdc8c8c8c8c8c8c8c8c8c8')).toBe(true);
    expect(isOxyFileId('01a0821e-d61a-7a78-b5d1-afb1850bd5a4')).toBe(true);
    expect(isOxyFileId('https://example.com/video.mp4')).toBe(false);
    expect(isOxyFileId('http://example.com/video.mp4')).toBe(false);
    expect(isOxyFileId('HTTPS://EXAMPLE.COM/video.mp4')).toBe(false);
    // Not an id and not a URL: a blank ref resolves to an empty media URL, so it
    // must not be sent to a batch lookup as an empty id.
    expect(isOxyFileId('')).toBe(false);
    expect(isOxyFileId('   ')).toBe(false);
  });

  /**
   * Production, 2026-10-10: the backfill stamped 26,228 videos and the post API
   * still served none of them an `hlsUrl`. Hydration reads a stored media item
   * through this list, and the ladder stamp was not on it.
   */
  it('readPersistedMediaFields carries the HLS ladder stamp through hydration', () => {
    expect(readPersistedMediaFields({ hlsReadyAt: '2026-10-10T01:42:43.597Z' })).toEqual({
      hlsReadyAt: '2026-10-10T01:42:43.597Z',
    });
    expect(readPersistedMediaFields({ hlsReadyAt: 'not a date' })).toEqual({});
    expect(readPersistedMediaFields({ hlsReadyAt: 1 })).toEqual({});
  });

  it('readPersistedMediaFields copies stored intrinsic fields', () => {
    const fields = readPersistedMediaFields({
      width: 1080,
      height: 1920,
      durationSec: 42.5,
      orientation: 'portrait',
      aspectRatio: 0.5625,
      alt: '  caption  ',
    });
    expect(fields).toEqual({
      width: 1080,
      height: 1920,
      durationSec: 42.5,
      orientation: 'portrait',
      aspectRatio: 0.5625,
      alt: 'caption',
    });
  });

  it('patchFromApAttachment maps AP dims, duration, alt, and orientation', () => {
    const patch = patchFromApAttachment({
      width: 720,
      height: 1280,
      duration: 33,
      name: 'Scene description',
    });
    expect(patch.width).toBe(720);
    expect(patch.height).toBe(1280);
    expect(patch.durationSec).toBe(33);
    expect(patch.alt).toBe('Scene description');
    expect(patch.orientation).toBe('portrait');
    expect(patch.aspectRatio).toBeCloseTo(720 / 1280);
  });

  it('patchFromApAttachment normalizes alt text to a single line', () => {
    // A federated `attachment.name` is remote text: it carries the whitespace of
    // the remote markup, and a `.trim()` alone leaves the newline INSIDE it —
    // which the client renders verbatim (`white-space: pre-wrap`).
    const patch = patchFromApAttachment({ name: '  Un gato\n  en una caja  ' });
    expect(patch.alt).toBe('Un gato en una caja');
  });

  it('patchFromApAttachment omits a whitespace-only alt', () => {
    expect(patchFromApAttachment({ name: '  \n  ' }).alt).toBeUndefined();
  });

  it('readPersistedMediaFields normalizes a stored multi-line alt', () => {
    expect(readPersistedMediaFields({ alt: 'linea\n\nuno' }).alt).toBe('linea uno');
  });

  it('mergeMediaItem preserves author alt when patch omits it', () => {
    const base: MediaItem = { id: 'abc', type: 'image', alt: 'keep me' };
    const merged = mergeMediaItem(base, { width: 100, height: 200 });
    expect(merged.alt).toBe('keep me');
    expect(merged.width).toBe(100);
  });

  it('mergeMediaItem normalizes the alt it takes from a patch', () => {
    const base: MediaItem = { id: 'abc', type: 'image', alt: 'old' };
    expect(mergeMediaItem(base, { alt: '  nueva\n  descripción ' }).alt).toBe('nueva descripción');
    // A whitespace-only patch alt does not overwrite a real one.
    expect(mergeMediaItem(base, { alt: '   ' }).alt).toBe('old');
  });
});

describe('MediaMetadataService.enrichFromOxy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('copies Oxy by-ids fields onto matching media items', async () => {
    const { getServiceOxyClient } = await import('../../utils/oxyHelpers');
    const metadataByIds = vi.fn().mockResolvedValue([
      {
        id: '65fdc8c8c8c8c8c8c8c8c8c8',
        width: 1080,
        height: 1920,
        durationSec: 25,
        orientation: 'portrait',
        aspectRatio: 0.5625,
        size: 12345,
      },
    ]);
    vi.mocked(getServiceOxyClient).mockReturnValue({
      assets: { metadataByIds },
    } as never);

    const { mediaMetadataService } = await import('../../services/media/MediaMetadataService');
    const items: MediaItem[] = [{ id: '65fdc8c8c8c8c8c8c8c8c8c8', type: 'video' }];
    const enriched = await mediaMetadataService.enrichFromOxy(items);

    expect(enriched[0]).toMatchObject({
      width: 1080,
      height: 1920,
      durationSec: 25,
      orientation: 'portrait',
      aspectRatio: 0.5625,
      sizeBytes: 12345,
    });
  });

  it("copies Oxy's audio-track bit, and keeps a known one when Oxy's answer has none", async () => {
    const { getServiceOxyClient } = await import('../../utils/oxyHelpers');
    const metadataByIds = vi.fn().mockResolvedValue([
      { id: 'silent', width: 480, height: 480, durationSec: 4, size: 90_000, hasAudio: false },
      { id: 'unprobed', width: 1920, height: 1080 },
    ]);
    vi.mocked(getServiceOxyClient).mockReturnValue({ assets: { metadataByIds } } as never);

    const { mediaMetadataService, mediaMetadataChanged } = await import(
      '../../services/media/MediaMetadataService'
    );
    const items: MediaItem[] = [
      { id: 'silent', type: 'video' },
      { id: 'unprobed', type: 'video', hasAudio: true },
    ];
    const [silent, unprobed] = await mediaMetadataService.enrichFromOxy(items);

    expect(silent.hasAudio).toBe(false);
    expect(unprobed.hasAudio).toBe(true);
    // The bit is one of the facts a backfill persists by.
    expect(mediaMetadataChanged([items[0]], [silent])).toBe(true);
    expect(readPersistedMediaFields({ hasAudio: false }).hasAudio).toBe(false);
    expect(readPersistedMediaFields({ hasAudio: 'no' })).not.toHaveProperty('hasAudio');
  });

  it("copies a video's caption tracks and custom poster revision from Oxy", async () => {
    const fileId = '01a12355-5f04-73a5-bb5b-dbf6f53ce700';
    const { getServiceOxyClient } = await import('../../utils/oxyHelpers');
    const metadataByIds = vi.fn().mockResolvedValue([
      {
        id: fileId,
        captions: [
          {
            lang: 'es',
            label: ' Español ',
            auto: false,
            readyAt: '2026-12-09T10:00:00.000Z',
            url: 'x',
          },
          { lang: 'en', auto: true, readyAt: '2026-12-09T11:00:00.000Z' },
          { lang: 'fr', label: 'Français', auto: false, readyAt: 'not a date' },
        ],
        posterRevision: '2026-12-09T12:00:00.000Z',
      },
    ]);
    vi.mocked(getServiceOxyClient).mockReturnValue({ assets: { metadataByIds } } as never);
    const { mediaMetadataService } = await import('../../services/media/MediaMetadataService');

    const [enriched] = await mediaMetadataService.enrichFromOxy([{ id: fileId, type: 'video' }]);

    expect(enriched.captions).toEqual([
      { lang: 'es', label: 'Español', auto: false, readyAt: '2026-12-09T10:00:00.000Z' },
      { lang: 'en', label: 'en', auto: true, readyAt: '2026-12-09T11:00:00.000Z' },
    ]);
    expect(enriched.posterRevision).toBe('2026-12-09T12:00:00.000Z');

    // Oxy's next answer has neither: the tracks clear to an empty set and the
    // poster is the automatic one again.
    metadataByIds.mockResolvedValue([{ id: fileId }]);
    const [cleared] = await mediaMetadataService.enrichFromOxy([enriched]);
    expect(cleared.captions).toEqual([]);
    expect(cleared).not.toHaveProperty('posterRevision');

    // A video that never had tracks does not grow the field.
    const [plain] = await mediaMetadataService.enrichFromOxy([{ id: fileId, type: 'video' }]);
    expect(plain).not.toHaveProperty('captions');
  });

  it("copies Oxy's HLS ladder stamp, which is what lets players leave the original", async () => {
    const fileId = '01a12355-5f04-73a5-bb5b-dbf6f53ce659';
    const { getServiceOxyClient } = await import('../../utils/oxyHelpers');
    vi.mocked(getServiceOxyClient).mockReturnValue({
      assets: {
        metadataByIds: vi.fn().mockResolvedValue([
          {
            id: fileId,
            width: 1916,
            height: 1078,
            durationSec: 30,
            hlsReadyAt: '2026-10-10T18:00:00.000Z',
          },
        ]),
      },
    } as never);

    const { mediaMetadataService } = await import('../../services/media/MediaMetadataService');
    const [enriched] = await mediaMetadataService.enrichFromOxy([{ id: fileId, type: 'video' }]);

    expect(enriched.hlsReadyAt).toBe('2026-10-10T18:00:00.000Z');
  });

  it.each(['2026-09-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'])(
    'consumes typed rejection for observed generation %s during ingestion',
    async (storedAt) => {
      const fileId = 'rejected-video';
      const rejectedAt = '2026-10-01T00:00:00.000Z';
      const newerAt = '2026-10-23T00:00:00.000Z';
      const asset: ServiceAssetMetadata = {
        id: fileId,
        sha256: 'fixture',
        mime: 'video/mp4',
        size: 123,
        status: 'active',
        width: 1080,
        height: 1920,
        hlsRejectedReadyAt: rejectedAt,
      };
      const { getServiceOxyClient } = await import('../../utils/oxyHelpers');
      const metadataByIds = vi.fn().mockResolvedValue([asset]);
      vi.mocked(getServiceOxyClient).mockReturnValue({ assets: { metadataByIds } } as never);
      const { mediaMetadataService } = await import('../../services/media/MediaMetadataService');
      const items: MediaItem[] = [
        { id: fileId, type: 'video', hlsReadyAt: storedAt, alt: 'Keep caption' },
        {
          id: fileId,
          type: 'video',
          hlsReadyAt: newerAt,
          width: 720,
          height: 1280,
          orientation: 'portrait',
          aspectRatio: 0.5625,
        },
        { id: fileId, type: 'video' },
      ];
      const result = await mediaMetadataService.enrichFromOxyWithRejections(items);
      expect(result.rejectedHls.get(fileId)).toBe(rejectedAt);
      expect(result.items[0]).toMatchObject({ width: 1080, height: 1920, alt: 'Keep caption' });
      expect(result.items[0]).not.toHaveProperty('hlsReadyAt');
      expect(result.items[1]).toEqual(items[1]);
      expect(result.items[2]).not.toHaveProperty('hlsReadyAt');
      expect(items[0].hlsReadyAt).toBe(storedAt);

      const { hlsRejectedReadyAt: _rejection, ...unknown } = asset;
      metadataByIds.mockResolvedValue([unknown]);
      expect((await mediaMetadataService.enrichFromOxy(items))[0].hlsReadyAt).toBe(storedAt);
      metadataByIds.mockResolvedValue([{ ...unknown, hlsReadyAt: newerAt }]);
      expect((await mediaMetadataService.enrichFromOxy(result.items))[0].hlsReadyAt).toBe(newerAt);
      metadataByIds.mockResolvedValue([
        { ...unknown, hlsReadyAt: rejectedAt, width: 1920, height: 1080, orientation: 'landscape' },
      ]);
      expect((await mediaMetadataService.enrichFromOxy(items))[1]).toEqual(items[1]);
    },
  );

  /**
   * The regression that made this file worth reopening, exercised end to end
   * rather than through the predicate: a modern Oxy id must reach the by-ids
   * call and come back enriched. Asserting the ARGUMENT matters as much as the
   * result — the failure was not a wrong value but an empty request, and an
   * enrich that asks about nothing returns the items unchanged and logs nothing.
   */
  it('enriches an asset whose id is a uuid v7 (post-cutover Oxy ids)', async () => {
    const fileId = '01a0821e-d61a-7a78-b5d1-afb1850bd5a4';
    const { getServiceOxyClient } = await import('../../utils/oxyHelpers');
    const metadataByIds = vi
      .fn()
      .mockResolvedValue([
        { id: fileId, width: 720, height: 1280, durationSec: 12, orientation: 'portrait' },
      ]);
    vi.mocked(getServiceOxyClient).mockReturnValue({
      assets: { metadataByIds },
    } as never);

    const { mediaMetadataService } = await import('../../services/media/MediaMetadataService');
    const enriched = await mediaMetadataService.enrichFromOxy([{ id: fileId, type: 'video' }]);

    expect(metadataByIds).toHaveBeenCalledWith([fileId]);
    expect(enriched[0]).toMatchObject({ width: 720, height: 1280, durationSec: 12 });
  });

  /**
   * The other half of the discriminator: a federated item the media cache never
   * mirrored still holds its ORIGIN URL in `id`, and Oxy has nothing to say about
   * it. Widening the predicate must not turn those into a batch of nonsense ids.
   */
  it('never asks Oxy about a media item whose id is a remote URL', async () => {
    const { getServiceOxyClient } = await import('../../utils/oxyHelpers');
    const metadataByIds = vi.fn().mockResolvedValue([]);
    vi.mocked(getServiceOxyClient).mockReturnValue({
      assets: { metadataByIds },
    } as never);

    const { mediaMetadataService } = await import('../../services/media/MediaMetadataService');
    const items: MediaItem[] = [{ id: 'https://remote.example/video.mp4', type: 'video' }];

    expect(await mediaMetadataService.enrichFromOxy(items)).toBe(items);
    expect(metadataByIds).not.toHaveBeenCalled();
  });

  /**
   * `needsOxyRetry` is what re-queues the BullMQ job while Oxy's ffprobe is still
   * running. It shares the discriminator, so it failed the same way and just as
   * quietly: "nothing pending" for every modern upload, which retired the retry
   * that the whole job exists for.
   */
  it('reports a pending retry for a uuid v7 video with no dimensions yet', async () => {
    const { mediaMetadataService } = await import('../../services/media/MediaMetadataService');
    const pending: MediaItem[] = [{ id: '01a0821e-d61a-7a78-b5d1-afb1850bd5a4', type: 'video' }];

    expect(mediaMetadataService.needsOxyRetry(pending)).toBe(true);
    expect(
      mediaMetadataService.needsOxyRetry([
        {
          ...pending[0],
          width: 720,
          height: 1280,
          durationSec: 12,
          hlsReadyAt: '2026-10-10T18:00:00.000Z',
        },
      ]),
    ).toBe(false);
  });

  /**
   * Production, 2026-10-10: an Instagram reel uploaded as VP9 showed only its
   * poster on an iPhone. Oxy had finished its H.264 ladder, but nothing ever
   * copied the stamp, so the DTO carried no `hlsUrl` and every player was handed
   * the VP9 original. A video keeps retrying until the ladder is stamped.
   */
  it('keeps a video pending until Oxy has finished its HLS ladder', async () => {
    const { mediaMetadataService } = await import('../../services/media/MediaMetadataService');
    const probed: MediaItem = {
      id: '01a12355-5f04-73a5-bb5b-dbf6f53ce659',
      type: 'video',
      width: 1916,
      height: 1078,
      durationSec: 30,
    };

    expect(mediaMetadataService.needsOxyRetry([probed])).toBe(true);
    expect(
      mediaMetadataService.needsOxyRetry([{ ...probed, hlsReadyAt: '2026-10-10T18:00:00.000Z' }]),
    ).toBe(false);
    // An image has no ladder to wait for.
    expect(
      mediaMetadataService.needsOxyRetry([{ id: probed.id, type: 'image', width: 1, height: 1 }]),
    ).toBe(false);
  });

  /**
   * Production, 2026-09-27: National Geographic's Graph-imported IMAGES kept no
   * width/height hours after import. Oxy probes images asynchronously too, and
   * the retry asked only about videos, so an image whose inline enrichment beat
   * the probe was never retried.
   */
  it('reports a pending retry for an Oxy IMAGE with no dimensions yet', async () => {
    const { mediaMetadataService } = await import('../../services/media/MediaMetadataService');
    const image: MediaItem = { id: '01a0e27d-6547-7866-8621-e8c3155f5170', type: 'image' };

    expect(mediaMetadataService.needsOxyRetry([image])).toBe(true);
    // An image has no duration to wait for: dimensions settle it.
    expect(mediaMetadataService.needsOxyRetry([{ ...image, width: 1080, height: 1350 }])).toBe(
      false,
    );
    // A remote (proxied) image is not Oxy's to probe.
    expect(
      mediaMetadataService.needsOxyRetry([{ id: 'https://remote.example/a.jpg', type: 'image' }]),
    ).toBe(false);
  });
});
