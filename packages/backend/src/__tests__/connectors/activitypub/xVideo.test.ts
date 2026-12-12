import { beforeEach, describe, expect, it, vi } from 'vitest';

const getJson = vi.hoisted(() => vi.fn());
vi.mock('../../../connectors/activitypub/xTimeline', () => ({ getJson }));

import {
  fittingBridgedXVideo,
  fittingRendition,
  renditionSize,
  withBridgedXVideos,
  type XVideo,
} from '../../../connectors/activitypub/xVideo';

const MIB = 1024 * 1024;
const NOTE = 'https://bird.makeup/users/brivael/statuses/2131517208438153349';
const base = 'https://video.twimg.com/amplify_video/2131126567476862977/vid/avc1';
const r4k = `${base}/3840x2160/FNfE1XyqpujQqB8h.mp4`;
const r1080 = `${base}/1920x1080/8S4Y-idUL75gBR4l.mp4`;
const r720 = `${base}/1280x720/ZF38C1DtBrt6M9AA.mp4`;
const r360 = `${base}/640x360/MFy3Q1FzCMx276nb.mp4`;

/** FxTwitter's answer for the tweet of the report (2026-12-12): a 239 s 4K video. */
const status = {
  code: 200,
  tweet: {
    media: {
      videos: [
        {
          url: `${r4k}?tag=29`,
          width: 3840,
          height: 2160,
          duration: 239.274,
          variants: [
            {
              url: `${base}/../pl/UP97mx5SOPY8fMFa.m3u8?tag=29`,
              bitrate: 0,
              content_type: 'application/x-mpegURL',
            },
            { url: `${r360}?tag=29`, bitrate: 832000, content_type: 'video/mp4' },
            { url: `${r720}?tag=29`, bitrate: 2176000, content_type: 'video/mp4' },
            { url: `${r1080}?tag=29`, bitrate: 10368000, content_type: 'video/mp4' },
            { url: `${r4k}?tag=29`, bitrate: 25128000, content_type: 'video/mp4' },
          ],
        },
      ],
    },
  },
};

/** The files' real lengths on X's host. */
const lengths: Record<string, number> = {
  [`${r4k}?tag=29`]: 631_384_494,
  [`${r1080}?tag=29`]: 172_218_703,
  [`${r720}?tag=29`]: 38_517_874,
};
const lengthOf = vi.fn(async (url: string) => lengths[url]);

/** What the bridge attaches: X's top rendition, no size, no duration. */
const bridged = {
  media: [{ id: r4k, type: 'video' as const }],
  attachments: [{ type: 'media' as const, id: r4k, mediaType: 'video' as const }],
};

beforeEach(() => {
  getJson.mockReset();
  lengthOf.mockClear();
});

describe('an X video bridged without its size or length', () => {
  it('is stored as the best rendition that fits the copy, with X’s size and duration', async () => {
    getJson.mockResolvedValue(status);

    const out = await withBridgedXVideos(NOTE, bridged, { maxBytes: 200 * MIB, lengthOf });

    expect(out.media).toEqual([
      expect.objectContaining({
        id: `${r1080}?tag=29`,
        type: 'video',
        width: 1920,
        height: 1080,
        durationSec: 239.274,
        orientation: 'landscape',
      }),
    ]);
    // The attachment follows the item it describes.
    expect(out.attachments).toEqual([{ type: 'media', id: `${r1080}?tag=29`, mediaType: 'video' }]);
    expect(getJson).toHaveBeenCalledWith('https://api.fxtwitter.com/i/status/2131517208438153349');
  });

  it('keeps the bridge’s file when it fits, without measuring it', async () => {
    getJson.mockResolvedValue({
      ...status,
      tweet: { media: { videos: [{ ...status.tweet.media.videos[0], duration: 20 }] } },
    });

    const out = await withBridgedXVideos(NOTE, bridged, { maxBytes: 200 * MIB, lengthOf });

    expect(out.media[0]).toMatchObject({ id: r4k, width: 3840, height: 2160, durationSec: 20 });
    expect(out.attachments[0].id).toBe(r4k);
    expect(lengthOf).not.toHaveBeenCalled();
  });

  it('takes the size X writes in the address when FxTwitter does not answer', async () => {
    getJson.mockResolvedValue(undefined);

    const out = await withBridgedXVideos(NOTE, bridged, { maxBytes: 200 * MIB, lengthOf });

    expect(out.media[0]).toMatchObject({ id: r4k, width: 3840, height: 2160 });
    expect(out.media[0].durationSec).toBeUndefined();
    expect(out.attachments).toEqual(bridged.attachments);
  });

  it('asks nothing for a Note that is not a bridged tweet, or a tweet without an X video', async () => {
    const other = await withBridgedXVideos('https://mastodon.social/users/a/statuses/1', bridged);
    const picture = {
      media: [{ id: 'https://pbs.twimg.com/media/a.jpg', type: 'image' as const }],
      attachments: [],
    };
    const noVideo = await withBridgedXVideos(NOTE, picture);

    expect(other).toBe(bridged);
    expect(noVideo).toBe(picture);
    expect(getJson).not.toHaveBeenCalled();
  });
});

describe('fittingRendition', () => {
  const video: XVideo = {
    durationSec: 239.274,
    renditions: [
      { url: r4k, bitrate: 25128000 },
      { url: r1080, bitrate: 10368000 },
      { url: r720, bitrate: 2176000 },
    ],
  };

  it('takes the smallest when none fits: it still plays through the proxy', async () => {
    const tiny = await fittingRendition(video, 1 * MIB, async () => 2 * MIB);
    expect(tiny?.url).toBe(r720);
  });

  it('measures a rendition with no duration to estimate it by', async () => {
    const out = await fittingRendition(
      { ...video, durationSec: undefined },
      200 * MIB,
      async (url) => (url === r1080 ? 150 * MIB : undefined),
    );
    expect(out?.url).toBe(r1080);
  });
});

describe('a stored X video too large to copy', () => {
  it('gets X’s best rendition that fits', async () => {
    getJson.mockResolvedValue(status);
    await expect(fittingBridgedXVideo(NOTE, r4k, { maxBytes: 200 * MIB, lengthOf })).resolves.toBe(
      `${r1080}?tag=29`,
    );
  });

  it('gets nothing for another network’s video, or when the fitting file is the stored one', async () => {
    getJson.mockResolvedValue(status);
    await expect(
      fittingBridgedXVideo('https://mastodon.social/users/a/statuses/1', r4k),
    ).resolves.toBeUndefined();
    await expect(
      fittingBridgedXVideo(NOTE, r4k, { maxBytes: 700 * MIB, lengthOf }),
    ).resolves.toBeUndefined();
  });
});

describe('renditionSize', () => {
  it('reads X’s WxH path segment', () => {
    expect(renditionSize(`${r720}?tag=29`)).toEqual({ width: 1280, height: 720 });
    expect(renditionSize('https://video.twimg.com/tweet_video/abc.mp4')).toBeUndefined();
  });
});
