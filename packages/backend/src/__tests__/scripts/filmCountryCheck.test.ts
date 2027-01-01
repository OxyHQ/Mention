import { describe, expect, it } from 'bun:test';
import type { CatalogFilmDetail } from '@mention/shared-types';
import {
  filmAddresses,
  firstPlaylistEntry,
  probeAddress,
  probeAll,
  siteAddresses,
  verdict,
  type FetchLike,
} from '../../scripts/lib/filmCountryCheck';

/** What the CDN answers a reader by country: `US` is served, any other is refused. */
function cdn(country: string): FetchLike {
  const served = (url: string) => {
    const { pathname } = new URL(url);
    if (pathname.startsWith('/content/') || pathname.startsWith('/variants/')) {
      return country === 'US'
        ? new Response('bytes', { status: 200 })
        : new Response(null, { status: 451, headers: { 'cache-control': 'private, no-store' } });
    }
    if (pathname.endsWith('720p.m3u8')) return new Response('#EXTM3U\n0.ts\n', { status: 200 });
    if (pathname.endsWith('.ts')) return new Response('bytes', { status: 200 });
    if (pathname.endsWith('.m3u8')) {
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nrendition/720p.m3u8\n', {
        status: 200,
      });
    }
    // `/<file id>`: the address of a file is a redirect to the object holding its bytes.
    const thumb = new URL(url).searchParams.get('variant');
    const location = thumb ? '/variants/2027/01/aa/abc/thumb.webp' : '/content/2027/01/aa/abc.png';
    return new Response(null, { status: 302, headers: { location } });
  };
  return async (url) => served(url);
}

const detail = {
  id: 'film-id',
  slug: 'city-lights-1931',
  url: 'https://mention.org/watch/film-id',
  poster: {
    url: 'https://cloud.oxy.so/poster',
    thumbUrl: 'https://cloud.oxy.so/poster?variant=w640',
  },
  backdrop: { url: 'https://cloud.oxy.so/backdrop' },
  titleLogo: {
    url: 'https://cloud.oxy.so/logo',
    thumbUrl: 'https://cloud.oxy.so/logo?variant=thumb',
  },
  titleLogos: [
    {
      language: 'en',
      title: 'City Lights',
      alt: 'City Lights',
      source: 'adapted',
      image: { url: 'https://cloud.oxy.so/logo' },
    },
  ],
  trailer: {
    url: 'https://cloud.oxy.so/trailer/hls_master.m3u8',
    posterUrl: 'https://cloud.oxy.so/trailer-still',
  },
  video: {
    url: 'https://cloud.oxy.so/feature/hls_master.m3u8',
    hlsUrl: 'https://cloud.oxy.so/feature/hls_master.m3u8',
  },
  subtitles: [{ language: 'en', url: 'https://mention.org/watch/film-id/subtitles/en.vtt' }],
} as unknown as CatalogFilmDetail;

describe('the addresses a film names to a reader', () => {
  it('lists its artwork, every title logo with its rendition, its preview, its stream and its subtitles, each once', () => {
    const urls = filmAddresses(detail).map(({ url }) => url);
    expect(urls).toEqual([
      'https://cloud.oxy.so/poster',
      'https://cloud.oxy.so/poster?variant=w640',
      'https://cloud.oxy.so/backdrop',
      'https://cloud.oxy.so/logo',
      'https://cloud.oxy.so/logo?variant=thumb',
      'https://cloud.oxy.so/trailer/hls_master.m3u8',
      'https://cloud.oxy.so/trailer-still',
      'https://cloud.oxy.so/feature/hls_master.m3u8',
      'https://mention.org/watch/film-id/subtitles/en.vtt',
    ]);
  });

  it('names Mention’s own page and share image beside them', () => {
    expect(siteAddresses('https://mention.org/', 'film-id').map(({ url }) => url)).toEqual([
      'https://mention.org/watch/film-id',
      'https://mention.org/watch/film-id/share.jpg',
    ]);
  });
});

describe('an address followed to where it answers', () => {
  it('records each hop of a redirect, and the answer at its end', async () => {
    const { hops } = await probeAddress(cdn('RO'), 'https://cloud.oxy.so/logo');
    expect(hops.map(({ status }) => status)).toEqual([302, 451]);
    expect(hops[0]?.location).toBe('https://cloud.oxy.so/content/2027/01/aa/abc.png');
    expect(hops[1]?.cacheControl).toBe('private, no-store');
  });

  it('follows an HLS playlist to its first rendition', async () => {
    expect(
      firstPlaylistEntry(
        '#EXTM3U\n#EXT-X-VERSION:3\n\nseg/0.ts\nseg/1.ts\n',
        'https://a.test/x/m.m3u8',
      ),
    ).toBe('https://a.test/x/seg/0.ts');
    const probes = await probeAll(cdn('US'), [
      { label: 'feature', url: 'https://cloud.oxy.so/f/hls_master.m3u8' },
    ]);
    expect(probes.map(({ label }) => label)).toEqual([
      'feature',
      'feature → 720p.m3u8',
      'feature → 0.ts',
    ]);
  });
});

describe('the verdict on a film’s addresses', () => {
  const addresses = [
    ...siteAddresses('https://mention.org', 'film-id'),
    ...filmAddresses(detail),
  ].filter(({ url }) => url.startsWith('https://cloud.oxy.so/') && !url.includes('m3u8'));

  it('passes a blocked film only when every address ends in 451, a redirect hop not counting for itself', async () => {
    expect(verdict(await probeAll(cdn('RO'), addresses), 'blocked')).toMatchObject({
      ok: true,
      failures: [],
    });
    // The same addresses from a country the film is shown in are not blocked.
    const inside = verdict(await probeAll(cdn('US'), addresses), 'blocked');
    expect(inside.ok).toBe(false);
    expect(inside.failures.length).toBe(addresses.length);
    expect(verdict(await probeAll(cdn('US'), addresses), 'allowed').ok).toBe(true);
  });

  it('fails a logo that answers outside the film’s countries, whatever its neighbours answer', async () => {
    const leaking: FetchLike = async (url, init) =>
      url.includes('/logo') ? new Response('bytes', { status: 200 }) : cdn('RO')(url, init);
    const result = verdict(await probeAll(leaking, addresses), 'blocked');
    expect(result.ok).toBe(false);
    expect(result.failures.map(({ url }) => url)).toEqual([
      'https://cloud.oxy.so/logo',
      'https://cloud.oxy.so/logo?variant=thumb',
    ]);
  });

  it('gives no verdict on an address Cloudflare challenged, and does not pass it', async () => {
    const challenged: FetchLike = async () =>
      new Response('challenge', { status: 403, headers: { 'cf-mitigated': 'challenge' } });
    const result = verdict(
      await probeAll(challenged, siteAddresses('https://mention.org', 'film-id')),
      'blocked',
    );
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual([]);
    expect(result.inconclusive.map(({ label }) => label)).toEqual(['film page', 'share image']);
  });
});
