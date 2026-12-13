import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Verifies the single server-authoritative media URL resolver:
 *  - Oxy file id → CDN/stream URL + `thumb` variant thumbnail.
 *  - external http(s) → wrapped behind our `/media/proxy` (url + thumb) and
 *    `/media/poster` (posterUrl).
 *  - own-origin http(s) (backend public URL or Oxy API origin) → passthrough.
 *  - empty/falsy → empty url.
 *
 * The URL builder is the REAL SDK, reached through the resolver's own leaf
 * module. A stub used to stand in for it and answered `api.oxy.so/assets/<id>/
 * stream` — a shape the SDK does not produce for a public asset — so every URL
 * assertion here described the stub rather than what the API emits. It is spied
 * on, not replaced, so the call-argument assertions still hold.
 */

const PUBLIC_BASE = 'https://api.mention.earth';
const OXY_BASE = 'https://api.oxy.so';
const CLOUD_BASE = 'https://cloud.oxy.so';

// Pin the backend public origin deterministically. The real `config` reads
// `MENTION_PUBLIC_API_URL` once at module load, so mocking the module avoids any
// cross-test env-timing flakiness while still exercising `config.publicApiUrl`.
// The literal must be inlined: `vi.mock` is hoisted above local `const`s.
vi.mock('../../config', () => ({
  config: { publicApiUrl: 'https://api.mention.earth' },
}));

vi.mock('../../utils/oxyCdnUrlClient', async () => {
  const { OxyServices } = await vi.importActual<typeof import('@oxy.so/core')>('@oxy.so/core');
  return { oxyCdnUrlClient: new OxyServices({ baseURL: 'https://api.oxy.so' }) };
});

import { oxyCdnUrlClient } from '../../utils/oxyCdnUrlClient';
import { resolveMediaRef, resolveAvatarUrl, resolveMediaItems } from '../../utils/mediaResolver';
import {
  MEDIA_HLS_PROCESSING_WINDOW_MS,
  MEDIA_METADATA_ENRICH_BACKOFF_BASE_MS,
  MEDIA_METADATA_ENRICH_JOB_ATTEMPTS,
} from '../../queue/constants';

const publicUrl = vi.spyOn(oxyCdnUrlClient.assets, 'publicUrl');

describe('resolveMediaRef', () => {
  beforeEach(() => {
    publicUrl.mockClear();
  });

  it('resolves an Oxy file id to original url + w320 thumb + w2048 fullUrl', () => {
    const result = resolveMediaRef('file123');

    // `url` is the no-variant original (also the playable source for videos).
    expect(result.url).toBe(`${CLOUD_BASE}/file123`);
    // Thumbnail uses a display-sized variant, NOT the 256px `thumb` crop.
    // The post media card / profile grid are ≤320px, so this is `w320`.
    expect(result.thumbUrl).toBe(`${CLOUD_BASE}/file123?variant=w320`);
    // For an image-like asset the poster mirrors the thumbnail.
    expect(result.posterUrl).toBe(result.thumbUrl);
    // The lightbox upgrade uses a large variant, not the raw original.
    expect(result.fullUrl).toBe(`${CLOUD_BASE}/file123?variant=w2048`);
    expect(publicUrl).toHaveBeenCalledWith('file123');
    expect(publicUrl).toHaveBeenCalledWith('file123', 'w320');
    expect(publicUrl).toHaveBeenCalledWith('file123', 'w2048');
  });

  it('wraps an external http(s) url behind /media/proxy and /media/poster, asking for sized variants', () => {
    const external = 'https://mastodon.social/media/abc.jpg';
    const result = resolveMediaRef(external);

    const encoded = encodeURIComponent(external);
    // `url` is the un-varianted original (and the playable source for a video).
    expect(result.url).toBe(`${PUBLIC_BASE}/media/proxy?url=${encoded}`);
    expect(result.thumbUrl).toBe(`${PUBLIC_BASE}/media/proxy?url=${encoded}&variant=w320`);
    expect(result.posterUrl).toBe(`${PUBLIC_BASE}/media/poster?url=${encoded}`);
    expect(result.fullUrl).toBe(`${PUBLIC_BASE}/media/proxy?url=${encoded}&variant=w2048`);
    // External URLs never touch the Oxy file URL builder.
    expect(publicUrl).not.toHaveBeenCalled();
  });

  it('never gives federated media a thumbUrl identical to its full-size url', () => {
    // THE regression this guards: `thumbUrl` used to be the very same
    // un-varianted proxy URL as `url`, so a feed card — which renders `thumbUrl`
    // directly — downloaded the remote ORIGINAL to fill a ≤320px box (measured at
    // 2.5 MB for one Mastodon PNG, 3.9 MB for one Pleroma JPEG). The two URLs
    // being distinct is what lets the proxy tell a thumbnail request from a
    // full-size one at all.
    //
    // Asserted across several origins because the fix must not be tied to any one
    // server's URL conventions: Mastodon exposes a `/small/` sibling of
    // `/original/`, but Pleroma serves its preview at byte-identical bytes to the
    // full image and Bluesky uses an opaque blob endpoint, so nothing may be
    // inferred from the remote path.
    const origins = [
      'https://cdn.masto.host/inst/media_attachments/files/1/2/3/original/abc.png',
      'https://annihilation.social/media/0f1e-2d3c/photo.jpeg?name=photo.jpeg',
      'https://misskey.io/files/9a8b7c6d-1234',
      'https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/xyz@jpeg',
    ];

    for (const origin of origins) {
      const result = resolveMediaRef(origin);
      expect(result.thumbUrl).toBeDefined();
      expect(result.thumbUrl).not.toBe(result.url);
      expect(result.thumbUrl).toContain('variant=w320');
      // The lightbox must still be able to reach the full image.
      expect(result.url).toBe(`${PUBLIC_BASE}/media/proxy?url=${encodeURIComponent(origin)}`);
      expect(result.url).not.toContain('variant=');
    }
  });

  it('keeps the remote url intact inside the proxy variant URLs', () => {
    // The variant is appended as a separate query parameter, so a remote URL that
    // itself carries a query string (Pleroma and Bluesky both do) must survive
    // encoded and unmodified — otherwise the proxy would fetch a different asset.
    const external = 'https://annihilation.social/media/uuid/a%20b.jpg?name=a%20b.jpg';
    const result = resolveMediaRef(external);

    const parsed = new URL(result.thumbUrl as string);
    expect(parsed.searchParams.get('url')).toBe(external);
    expect(parsed.searchParams.get('variant')).toBe('w320');
  });

  it('passes through a URL already on our backend public origin', () => {
    const own = `${PUBLIC_BASE}/media/proxy?url=https%3A%2F%2Fexample.com%2Fa.png`;
    const result = resolveMediaRef(own);

    expect(result.url).toBe(own);
    expect(result.thumbUrl).toBeUndefined();
    expect(result.posterUrl).toBeUndefined();
  });

  it('passes through a URL already on the Oxy API origin', () => {
    // The API origin, not the CDN one: `getOwnHosts` is built from our public
    // base and the SDK's `baseURL`, so this is the case it exists for.
    const own = `${OXY_BASE}/assets/file999/stream?variant=thumb&expiresIn=600&token=opaque`;
    const result = resolveMediaRef(own);

    expect(result.url).toBe(own);
    expect(result.thumbUrl).toBeUndefined();
    expect(result.posterUrl).toBeUndefined();
  });

  it('resolves a public Oxy original URL like its bare file id', () => {
    const original = `${CLOUD_BASE}/mirrored%20file`;
    expect(resolveMediaRef(original)).toEqual({
      url: original,
      thumbUrl: `${original}?variant=w320`,
      posterUrl: `${original}?variant=w320`,
      fullUrl: `${original}?variant=w2048`,
    });
  });

  it.each([
    `${CLOUD_BASE}/file123?variant=thumb`,
    `${CLOUD_BASE}/file123?signature=opaque`,
    `${CLOUD_BASE}/content/2026/06/aa/photo.png`,
    'https://media.example.com/file123',
  ])('keeps existing proxy routing for %s', (reference) => {
    expect(resolveMediaRef(reference).url).toBe(
      `${PUBLIC_BASE}/media/proxy?url=${encodeURIComponent(reference)}`,
    );
  });

  it('returns an empty url for falsy refs', () => {
    expect(resolveMediaRef('').url).toBe('');
    expect(resolveMediaRef(undefined).url).toBe('');
    expect(resolveMediaRef(null).url).toBe('');
  });
});

describe('resolveAvatarUrl', () => {
  it('returns the dedicated avatar crop for an Oxy file id', () => {
    // Avatars use the dedicated 96px square `w96` crop (not the wider w320
    // used for post media, nor the 256px `thumb`), since they render tiny and
    // circular.
    expect(resolveAvatarUrl('avatar1')).toBe(`${CLOUD_BASE}/avatar1?variant=w96`);
  });

  it('returns the proxy url for an external avatar, asking for the avatar variant', () => {
    // An avatar renders tiny and circular, so it asks for `w96` — NOT the `w320`
    // post-media thumbnail `resolveMediaRef` would otherwise hand back.
    const external = 'https://cdn.example.com/avatar.png';
    expect(resolveAvatarUrl(external)).toBe(
      `${PUBLIC_BASE}/media/proxy?url=${encodeURIComponent(external)}&variant=w96`,
    );
  });

  it('proxies a genuinely-external federated avatar host (regression guard)', () => {
    // A truly-remote federated CDN must still be wrapped behind /media/proxy,
    // NOT treated as an Oxy CDN URL.
    const external = 'https://files.mastodon.social/accounts/avatars/original.png';
    expect(resolveAvatarUrl(external)).toBe(
      `${PUBLIC_BASE}/media/proxy?url=${encodeURIComponent(external)}&variant=w96`,
    );
  });

  it('attaches the avatar variant to an already-mirrored Oxy CDN url', () => {
    // A federated avatar Oxy mirrored to its CDN arrives as a final
    // cloud.oxy.so/<id> URL. It must get the avatar variant appended, NOT be
    // served as the no-variant original or double-proxied through /media/proxy.
    const mirrored = `${CLOUD_BASE}/abc123`;
    expect(resolveAvatarUrl(mirrored)).toBe(`${CLOUD_BASE}/abc123?variant=w96`);
  });

  it('is idempotent when the mirrored Oxy CDN url already carries a variant', () => {
    const mirrored = `${CLOUD_BASE}/abc123?variant=w320`;
    expect(resolveAvatarUrl(mirrored)).toBe(`${CLOUD_BASE}/abc123?variant=w96`);
  });

  it('returns undefined for an empty ref', () => {
    expect(resolveAvatarUrl('')).toBeUndefined();
    expect(resolveAvatarUrl(undefined)).toBeUndefined();
    expect(resolveAvatarUrl(null)).toBeUndefined();
  });
});

describe('resolveMediaItems', () => {
  beforeEach(() => {
    publicUrl.mockClear();
  });

  it('enriches each item while preserving id and type', () => {
    const items = resolveMediaItems([
      { id: 'file1', type: 'image' },
      { id: 'https://external.test/v.mp4', type: 'video' },
    ]);

    expect(items).toHaveLength(2);

    expect(items[0].id).toBe('file1');
    expect(items[0].type).toBe('image');
    expect(items[0].url).toBe(`${CLOUD_BASE}/file1`);
    expect(items[0].thumbUrl).toBe(`${CLOUD_BASE}/file1?variant=w320`);
    expect(items[0].fullUrl).toBe(`${CLOUD_BASE}/file1?variant=w2048`);

    const encoded = encodeURIComponent('https://external.test/v.mp4');
    expect(items[1].id).toBe('https://external.test/v.mp4');
    expect(items[1].type).toBe('video');
    // The playable source stays un-varianted; the poster keeps its own endpoint.
    expect(items[1].url).toBe(`${PUBLIC_BASE}/media/proxy?url=${encoded}`);
    expect(items[1].posterUrl).toBe(`${PUBLIC_BASE}/media/poster?url=${encoded}`);
    // A federated video's `thumbUrl` is its POSTER, never the proxied video
    // asking for an image variant: `/media/proxy` honours a variant only for
    // image content types, so that URL would hand an <Image> raw video bytes.
    expect(items[1].thumbUrl).toBe(`${PUBLIC_BASE}/media/poster?url=${encoded}`);
    expect(items[1].thumbUrl).not.toContain('/media/proxy');
  });

  it('gives a federated picture its thumbnail as its poster, never the video frame extractor', () => {
    // `/media/poster` reads a video's frame: asked for a picture it downloaded the picture to answer 415, uncached,
    // spending the endpoint's budget on every render.
    const [item] = resolveMediaItems([{ id: 'https://external.test/p.jpg', type: 'image' }]);
    const encoded = encodeURIComponent('https://external.test/p.jpg');
    expect(item.thumbUrl).toBe(`${PUBLIC_BASE}/media/proxy?url=${encoded}&variant=w320`);
    expect(item.posterUrl).toBe(item.thumbUrl);
    expect(item.posterUrl).not.toContain('/media/poster');
  });

  it('leaves the Oxy-file branch on its own variants, untouched by the federated fix', () => {
    // Pins that giving FEDERATED media a thumbnail path did not disturb the
    // native one: native items resolve through the SDK's file-URL builder with
    // the `MEDIA_VARIANT_*` taxonomy, and must never acquire a `/media/proxy`
    // URL (which would double-proxy our own CDN).
    const items = resolveMediaItems([
      { id: 'native-img', type: 'image' },
      { id: 'native-vid', type: 'video' },
    ]);

    expect(items[0].url).toBe(`${CLOUD_BASE}/native-img`);
    expect(items[0].thumbUrl).toBe(`${CLOUD_BASE}/native-img?variant=w320`);
    expect(items[0].posterUrl).toBe(`${CLOUD_BASE}/native-img?variant=w320`);
    expect(items[0].fullUrl).toBe(`${CLOUD_BASE}/native-img?variant=w2048`);

    expect(items[1].thumbUrl).toBe(`${CLOUD_BASE}/native-vid?variant=w320`);
    expect(items[1].fullUrl).toBeUndefined();

    for (const item of items) {
      for (const url of [item.url, item.thumbUrl, item.posterUrl, item.fullUrl]) {
        expect(url ?? '').not.toContain('/media/proxy');
      }
    }
  });

  it('gives a native video TWO still sizes: a grid-cell thumb and a player poster', () => {
    // The two surfaces differ by an order of magnitude — a ~130px grid cell
    // versus a full-width player — so one size cannot serve both. `thumb`(256)
    // used to serve both and was wrong at each end: 144x256 is soft fullscreen,
    // while the only other working option (the raw 1920px `poster`) is ~6x
    // oversized for a cell.
    const items = resolveMediaItems([{ id: 'video-file', type: 'video' }]);

    expect(items).toHaveLength(1);
    expect(items[0].url).toBe(`${CLOUD_BASE}/video-file`);
    expect(items[0].thumbUrl).toBe(`${CLOUD_BASE}/video-file?variant=w320`);
    expect(items[0].posterUrl).toBe(`${CLOUD_BASE}/video-file?variant=w1280`);
    expect(items[0].thumbUrl).not.toBe(items[0].posterUrl);
    expect(items[0].fullUrl).toBeUndefined();
  });

  it('uses direct Oxy video stills and keeps the animated original for an absolute GIF', () => {
    const video = `${CLOUD_BASE}/mirrored-video`;
    const gif = `${CLOUD_BASE}/mirrored-gif`;
    expect(
      resolveMediaItems([
        { id: video, type: 'video', alt: 'Seaside' },
        { id: gif, type: 'gif' },
      ]),
    ).toEqual([
      {
        id: video,
        type: 'video',
        alt: 'Seaside',
        url: video,
        thumbUrl: `${video}?variant=w320`,
        posterUrl: `${video}?variant=w1280`,
      },
      {
        id: gif,
        type: 'gif',
        url: gif,
        thumbUrl: gif,
        posterUrl: gif,
        fullUrl: gif,
      },
    ]);
  });

  it('never asks for a variant name the asset service does not generate', () => {
    // Every name emitted for a video must exist server-side. `thumb` for a video
    // was a hard 404 on the CDN until oxy-api learned to render image sizes from
    // the poster frame, and a name outside the taxonomy (`full`, `large`,
    // `original`) 404s for every mime.
    const generated = new Set([
      'w96',
      'w128',
      'thumb',
      'w320',
      'w640',
      'w1280',
      'w2048',
      'poster',
      'hls_master',
    ]);
    const items = resolveMediaItems([
      { id: 'video-file', type: 'video' },
      { id: 'img-file', type: 'image' },
    ]);

    for (const item of items) {
      for (const url of [item.url, item.thumbUrl, item.posterUrl, item.fullUrl, item.hlsUrl]) {
        const variant = url ? new URL(url).searchParams.get('variant') : null;
        if (variant) expect(generated).toContain(variant);
      }
    }
  });

  /**
   * THE RESOLVER MAY NOT ADVERTISE A LADDER IT CANNOT PROVE EXISTS.
   *
   * The manifest URL is derivable from the id, so this used to emit it for every
   * video. Oxy transcodes asynchronously and swallows per-rendition failures, so
   * for many videos there is no ladder — and the player found out by failing:
   * 403 on the manifest, a playback error, a fallback to the progressive
   * original, once per video per play. Measured on a Pixel 10 Pro.
   *
   * `hlsReadyAt` is Oxy's own record of the finished transcode. The two cases
   * below are the whole contract, and the second is the one that was missing.
   */
  it('resolves the hls_master variant as hlsUrl for a video whose ladder is ready', () => {
    const items = resolveMediaItems([
      { id: 'video-file', type: 'video', hlsReadyAt: '2026-09-08T10:00:00.000Z' },
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].hlsUrl).toBe(
      `${CLOUD_BASE}/video-file?variant=hls_master&revision=2026-09-08T10%3A00%3A00.000Z`,
    );
    expect(publicUrl).toHaveBeenCalledWith('video-file', 'hls_master', undefined, {
      revision: '2026-09-08T10:00:00.000Z',
    });
  });

  it('changes the browser URL when a ladder is repaired and keeps one generation stable', () => {
    const resolve = (hlsReadyAt: string) =>
      resolveMediaItems([{ id: 'video-file', type: 'video', hlsReadyAt }])[0];
    const old = resolve('2026-09-08T10:00:00.000Z');
    const repaired = resolve('2026-10-23T18:08:00.000Z');

    expect(repaired.hlsUrl).not.toBe(old.hlsUrl);
    expect(resolve('2026-10-23T21:08:00.000+03:00').hlsUrl).toBe(repaired.hlsUrl);
    expect(resolve('2026-10-23T18:08:00.000Z').hlsUrl).toBe(repaired.hlsUrl);
    expect(repaired.url).toBe(old.url);
    expect(repaired.posterUrl).toBe(old.posterUrl);
    expect(repaired).not.toHaveProperty('hlsReadyAt');
  });

  it('omits hlsUrl entirely for a video with no recorded ladder', () => {
    const items = resolveMediaItems([{ id: 'video-file', type: 'video' }]);

    expect(items).toHaveLength(1);
    // Not "an empty string" and not "the URL anyway": the key must be ABSENT, so
    // a client cannot tell the difference between "no ladder" and a field it
    // forgot to check.
    expect(items[0]).not.toHaveProperty('hlsUrl');
    expect(
      publicUrl.mock.calls.some(([id, variant]) => id === 'video-file' && variant === 'hls_master'),
    ).toBe(false);
  });

  it('still resolves poster and thumb for that video — only the ladder is withheld', () => {
    // The floor under the case above: withholding `hlsUrl` must not withhold the
    // frame the reel paints while it waits, or the fix trades a failed request
    // for a blank slide.
    const items = resolveMediaItems([{ id: 'video-file', type: 'video' }]);

    expect(items[0].posterUrl).toBeTruthy();
    expect(items[0].thumbUrl).toBeTruthy();
    expect(items[0].url).toBeTruthy();
  });

  /**
   * Captions and a custom poster (Watch/Clips 1.7, 1.8): Oxy's tracks reach the
   * wire as `{ lang, label, auto, url }`, each URL at the revision Oxy stored
   * the track at; a poster the owner chose revisions both stills.
   */
  it('serves caption tracks with their revisioned URL and without their stored revision', () => {
    const [item] = resolveMediaItems([
      {
        id: 'video-file',
        type: 'video',
        captions: [
          { lang: 'es', label: 'Español', auto: false, readyAt: '2026-12-09T10:00:00.000Z' },
          { lang: 'en', label: 'English', auto: true, readyAt: '2026-12-09T11:00:00.000Z' },
          { lang: 'fr', label: 'Français', auto: false },
        ],
      },
    ]);

    expect(item.captions).toEqual([
      {
        lang: 'es',
        label: 'Español',
        auto: false,
        url: `${CLOUD_BASE}/video-file?variant=captions_es&revision=2026-12-09T10%3A00%3A00.000Z`,
      },
      {
        lang: 'en',
        label: 'English',
        auto: true,
        url: `${CLOUD_BASE}/video-file?variant=captions_en&revision=2026-12-09T11%3A00%3A00.000Z`,
      },
    ]);
  });

  it('omits captions for a video without tracks and for federated video', () => {
    expect(resolveMediaItems([{ id: 'video-file', type: 'video' }])[0]).not.toHaveProperty(
      'captions',
    );
    expect(
      resolveMediaItems([
        {
          id: 'https://external.test/v.mp4',
          type: 'video',
          captions: [
            { lang: 'es', label: 'Español', auto: false, readyAt: '2026-12-09T10:00:00.000Z' },
          ],
        },
      ])[0],
    ).not.toHaveProperty('captions');
  });

  it("revisions both stills with the owner's poster, and keeps the revision off the wire", () => {
    const [chosen] = resolveMediaItems([
      { id: 'video-file', type: 'video', posterRevision: '2026-12-09T12:00:00.000Z' },
    ]);
    const [automatic] = resolveMediaItems([{ id: 'video-file', type: 'video' }]);

    expect(chosen.posterUrl).toBe(
      `${CLOUD_BASE}/video-file?variant=w1280&revision=2026-12-09T12%3A00%3A00.000Z`,
    );
    expect(chosen.thumbUrl).toBe(
      `${CLOUD_BASE}/video-file?variant=w320&revision=2026-12-09T12%3A00%3A00.000Z`,
    );
    expect(chosen).not.toHaveProperty('posterRevision');
    expect(automatic.posterUrl).toBe(`${CLOUD_BASE}/video-file?variant=w1280`);
  });

  it('does not populate hlsUrl for a federated (absolute-URL) video item', () => {
    const items = resolveMediaItems([{ id: 'https://external.test/v.mp4', type: 'video' }]);

    expect(items).toHaveLength(1);
    expect(items[0].hlsUrl).toBeUndefined();
  });

  it('drops items without an id and tolerates empty input', () => {
    expect(resolveMediaItems([])).toEqual([]);
    expect(resolveMediaItems(undefined)).toEqual([]);
    const partial = resolveMediaItems([
      { id: '', type: 'image' },
      { id: 'keep', type: 'image' },
    ]);
    expect(partial).toHaveLength(1);
    expect(partial[0].id).toBe('keep');
  });
});

/**
 * Intrinsic geometry is resolved once at ingest and persisted on the post, but
 * every branch of `resolveMediaItems` builds a FRESH object — so a field that
 * is not deliberately carried across is silently lost, and the client is left
 * to measure the bytes itself and re-lay-out. These cases pin the passthrough
 * on each branch (plain image, video, GIF), since they return from three
 * separate statements and a fix applied to only one would still regress the
 * others.
 */
describe('resolveMediaItems — persisted geometry passthrough', () => {
  const geometry = {
    width: 1200,
    height: 800,
    aspectRatio: 1.5,
    orientation: 'landscape',
  } as const;

  it('forwards width/height/aspectRatio/orientation for a native image', () => {
    const [item] = resolveMediaItems([{ id: 'img-file', type: 'image', ...geometry }]);

    expect(item).toMatchObject(geometry);
    // The URLs must still be resolved, not displaced by the geometry spread.
    expect(item.thumbUrl).toBe(`${CLOUD_BASE}/img-file?variant=w320`);
  });

  it('forwards geometry and durationSec for a video', () => {
    const [item] = resolveMediaItems([
      { id: 'video-file', type: 'video', ...geometry, durationSec: 12.5 },
    ]);

    expect(item).toMatchObject({ ...geometry, durationSec: 12.5 });
    expect(item.posterUrl).toBe(`${CLOUD_BASE}/video-file?variant=w1280`);
  });

  it('forwards geometry for a GIF', () => {
    const [item] = resolveMediaItems([{ id: 'gif-file', type: 'gif', ...geometry }]);

    expect(item).toMatchObject(geometry);
  });

  it('forwards geometry for federated (absolute-URL) media', () => {
    const [item] = resolveMediaItems([
      { id: 'https://external.test/i.png', type: 'image', ...geometry },
    ]);

    expect(item).toMatchObject(geometry);
  });

  it('omits geometry keys entirely when the item has none', () => {
    const [item] = resolveMediaItems([{ id: 'bare', type: 'image' }]);

    expect(item).not.toHaveProperty('width');
    expect(item).not.toHaveProperty('height');
    expect(item).not.toHaveProperty('aspectRatio');
    expect(item).not.toHaveProperty('orientation');
    expect(item).not.toHaveProperty('durationSec');
  });

  // The other side of the same property. Because every return site builds a
  // fresh object, the fields listed there ARE the public shape of a media cell —
  // which is how the geometry above went missing from the DTO for three weeks
  // while ingest kept storing it. That cuts both ways: the omission of these
  // fields is a deliberate boundary, not another oversight, so it is pinned
  // rather than left to be re-derived by whoever next widens the list.
  it('keeps ingest-only bookkeeping server-side', () => {
    const [item] = resolveMediaItems([
      {
        id: 'internal',
        type: 'image',
        ...geometry,
        sizeBytes: 12345,
        mime: 'image/jpeg',
        remoteUrl: 'https://remote.test/original.jpg',
        cachedFromFederation: true,
      },
    ]);

    expect(item).toMatchObject(geometry);
    expect(item).not.toHaveProperty('sizeBytes');
    expect(item).not.toHaveProperty('mime');
    // A federated item's ORIGIN url is the one that must never leak: the DTO
    // deliberately hands out our proxied url instead.
    expect(item).not.toHaveProperty('remoteUrl');
    expect(item).not.toHaveProperty('cachedFromFederation');
  });

  // The one deliberate widening since: `processing`. It is DERIVED here from the
  // post's age, never copied from the stored item, and the timestamp it is
  // derived from stays server-side like the rest of the bookkeeping.
  it('derives processing rather than passing a stored one through, and keeps hlsReadyAt off the wire', () => {
    const [video] = resolveMediaItems([
      { id: 'video-file', type: 'video', processing: true, sizeBytes: 1, mime: 'video/mp4' },
    ]);

    expect(Object.keys(video).sort()).toEqual(['id', 'posterUrl', 'thumbUrl', 'type', 'url']);

    const [ready] = resolveMediaItems([
      { id: 'video-file', type: 'video', hlsReadyAt: '2026-09-08T10:00:00.000Z' },
    ]);
    expect(Object.keys(ready).sort()).toEqual([
      'hlsUrl',
      'id',
      'posterUrl',
      'thumbUrl',
      'type',
      'url',
    ]);
  });
});

/**
 * `processing: true` tells a client that a native video's adaptive ladder is
 * still being made, which absence of `hlsUrl` alone cannot: older videos that
 * never got a ladder lack it too. Only the enrich job stamps `hlsReadyAt`, so the
 * answer is "is the post still inside that job's retry window".
 */
describe('resolveMediaItems — processing', () => {
  const NOW = Date.parse('2026-12-09T12:00:00.000Z');
  const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000);

  it('marks a native video with no ladder as processing inside the window', () => {
    const [item] = resolveMediaItems([{ id: 'video-file', type: 'video' }], {
      createdAt: minutesAgo(1),
      now: NOW,
    });

    expect(item.processing).toBe(true);
    expect(item).not.toHaveProperty('hlsUrl');
    // The progressive original stays playable while the ladder is made.
    expect(item.url).toBe(`${CLOUD_BASE}/video-file`);
  });

  it('accepts the createdAt as an ISO string', () => {
    const [item] = resolveMediaItems([{ id: 'video-file', type: 'video' }], {
      createdAt: minutesAgo(1).toISOString(),
      now: NOW,
    });

    expect(item.processing).toBe(true);
  });

  it('drops processing once the post is past the window: no ladder now means never', () => {
    const justInside = resolveMediaItems([{ id: 'video-file', type: 'video' }], {
      createdAt: new Date(NOW - MEDIA_HLS_PROCESSING_WINDOW_MS + 1),
      now: NOW,
    })[0];
    const atTheEdge = resolveMediaItems([{ id: 'video-file', type: 'video' }], {
      createdAt: new Date(NOW - MEDIA_HLS_PROCESSING_WINDOW_MS),
      now: NOW,
    })[0];
    const old = resolveMediaItems([{ id: 'video-file', type: 'video' }], {
      createdAt: minutesAgo(60 * 24 * 30),
      now: NOW,
    })[0];

    expect(justInside.processing).toBe(true);
    expect(atTheEdge).not.toHaveProperty('processing');
    expect(old).not.toHaveProperty('processing');
    expect(old).not.toHaveProperty('hlsUrl');
  });

  it('never marks a video whose ladder is ready: it carries hlsUrl instead', () => {
    const [item] = resolveMediaItems(
      [{ id: 'video-file', type: 'video', hlsReadyAt: '2026-12-09T11:59:00.000Z' }],
      { createdAt: minutesAgo(1), now: NOW },
    );

    expect(item.hlsUrl).toBeTruthy();
    expect(item).not.toHaveProperty('processing');
  });

  it('never marks a federated video (mirrored or not) or any image or GIF, however new the post', () => {
    const items = resolveMediaItems(
      [
        { id: 'https://external.test/v.mp4', type: 'video' },
        // A federated video mirrored to Oxy: a bare file id, but not an upload.
        {
          id: 'mirrored-file',
          type: 'video',
          remoteUrl: 'https://remote.test/v.mp4',
          cachedFromFederation: true,
        },
        { id: 'img-file', type: 'image' },
        { id: 'https://external.test/i.png', type: 'image' },
        { id: 'gif-file', type: 'gif' },
      ],
      { createdAt: minutesAgo(1), now: NOW },
    );

    expect(items).toHaveLength(5);
    for (const item of items) expect(item).not.toHaveProperty('processing');
  });

  it('never marks anything without a usable createdAt', () => {
    const none = resolveMediaItems([{ id: 'video-file', type: 'video' }])[0];
    const invalid = resolveMediaItems([{ id: 'video-file', type: 'video' }], {
      createdAt: 'not a date',
      now: NOW,
    })[0];

    expect(none).not.toHaveProperty('processing');
    expect(invalid).not.toHaveProperty('processing');
  });
});

/**
 * `gifLike: true` is the backend's verdict on a GIF-like video
 * (`isGifLikeMedia`): the app plays it inline like a GIF and opens neither Watch
 * nor Clips for it. The facts it reads (`sizeBytes`, `mime`) stay off the wire.
 */
describe('resolveMediaItems — gifLike', () => {
  const REAL = { width: 1920, height: 1080, durationSec: 30, sizeBytes: 12_000_000 };

  it('marks a short native video and a short federated one, and keeps the facts server-side', () => {
    const [native, federated] = resolveMediaItems([
      { id: 'video-file', type: 'video', ...REAL, durationSec: 4, mime: 'video/mp4' },
      { id: 'https://external.test/v.mp4', type: 'video', ...REAL, durationSec: 4 },
    ]);

    expect(native.gifLike).toBe(true);
    expect(federated.gifLike).toBe(true);
    expect(native).not.toHaveProperty('sizeBytes');
    expect(native).not.toHaveProperty('mime');
  });

  it('marks a video Oxy found silent, and keeps the audio bit off the wire', () => {
    const [silent, sounding] = resolveMediaItems([
      { id: 'silent', type: 'video', ...REAL, hasAudio: false },
      { id: 'sounding', type: 'video', ...REAL, hasAudio: true },
    ]);

    expect(silent.gifLike).toBe(true);
    expect(sounding).not.toHaveProperty('gifLike');
    expect(silent).not.toHaveProperty('hasAudio');
  });

  it('marks an animated image turned video and a tiny one', () => {
    const [converted, tiny] = resolveMediaItems([
      { id: 'converted', type: 'video', ...REAL, mime: 'image/gif' },
      { id: 'tiny', type: 'video', ...REAL, width: 240, height: 240 },
    ]);

    expect(converted.gifLike).toBe(true);
    expect(tiny.gifLike).toBe(true);
  });

  it('leaves a real video, an unprobed one, a picture and a GIF unmarked', () => {
    const items = resolveMediaItems([
      { id: 'video-file', type: 'video', ...REAL },
      { id: 'unprobed', type: 'video' },
      { id: 'img-file', type: 'image', ...REAL, durationSec: undefined, width: 100, height: 100 },
      // A GIF is a GIF already: the app knows it by its type.
      { id: 'gif-file', type: 'gif' },
    ]);

    expect(items).toHaveLength(4);
    for (const item of items) expect(item).not.toHaveProperty('gifLike');
  });
});

describe('MEDIA_HLS_PROCESSING_WINDOW_MS', () => {
  // BullMQ's exponential backoff waits base × 2^(n−1) before retry n.
  const lastAttemptAfterMs = Array.from(
    { length: MEDIA_METADATA_ENRICH_JOB_ATTEMPTS - 1 },
    (_, index) => MEDIA_METADATA_ENRICH_BACKOFF_BASE_MS * 2 ** index,
  ).reduce((sum, delay) => sum + delay, 0);

  it('covers every retry of the enrich job, the only thing that stamps hlsReadyAt', () => {
    expect(MEDIA_HLS_PROCESSING_WINDOW_MS).toBeGreaterThanOrEqual(lastAttemptAfterMs);
  });

  it('adds only a small margin on top of the backoff sum', () => {
    expect(MEDIA_HLS_PROCESSING_WINDOW_MS - lastAttemptAfterMs).toBeLessThanOrEqual(10 * 60_000);
  });
});
