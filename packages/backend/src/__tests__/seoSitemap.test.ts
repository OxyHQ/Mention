import { describe, expect, it } from 'bun:test';
import {
  NATIVE_SITEMAP_BUCKET,
  REMOTE_SITEMAP_MAX_PROFILES,
  REMOTE_SITEMAP_URL_CAP,
  SITEMAP_URL_LIMIT,
  renderSitemapIndex,
  renderUrlSet,
  renderVideoUrlSet,
  filmSitemapThumbnail,
  postPeriod,
  shardPath,
} from '../services/webshell/seoSitemap';

describe('SEO sitemap XML', () => {
  it('escapes URLs and emits real modification timestamps', () => {
    const xml = renderUrlSet([
      {
        loc: 'https://mention.earth/@a&b',
        lastModified: new Date('2026-09-08T12:00:00.000Z'),
      },
    ]);

    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('<loc>https://mention.earth/@a&amp;b</loc>');
    expect(xml).toContain('<lastmod>2026-09-08T12:00:00.000Z</lastmod>');
  });

  it('builds separate stable profile and post sitemap pages', () => {
    const xml = renderSitemapIndex({
      profiles: [
        { bucket: 0, page: 0 },
        { bucket: 31, page: 0 },
      ],
      posts: [{ bucket: 63, page: 2 }],
    });

    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('https://mention.earth/sitemaps/profiles-00-0.xml');
    expect(xml).toContain('https://mention.earth/sitemaps/profiles-1f-0.xml');
    expect(xml).toContain('https://mention.earth/sitemaps/posts-3f-2.xml');
  });

  it("states each child sitemap's lastmod in the index", () => {
    const xml = renderSitemapIndex({
      profiles: [{ bucket: 0, page: 0, lastmod: '2026-11-20T10:00:00.000Z' }],
      posts: [{ bucket: 0, page: 0 }],
    });

    expect(xml).toContain(
      '<sitemap><loc>https://mention.earth/sitemaps/profiles-00-0.xml</loc><lastmod>2026-11-20T10:00:00.000Z</lastmod></sitemap>',
    );
    // An unknown lastmod is left out, never invented.
    expect(xml).toContain(
      '<sitemap><loc>https://mention.earth/sitemaps/posts-00-0.xml</loc></sitemap>',
    );
  });

  it("lists a page's images with Google's image extension, only when it has some", () => {
    const xml = renderUrlSet([
      { loc: 'https://mention.earth/p/1', images: ['https://cloud.oxy.so/a?x=1&y=2'] },
      { loc: 'https://mention.earth/p/2' },
    ]);

    expect(xml).toContain('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"');
    expect(xml).toContain(
      '<url><loc>https://mention.earth/p/1</loc><image:image><image:loc>https://cloud.oxy.so/a?x=1&amp;y=2</image:loc></image:image></url>',
    );
    expect(xml).toContain('<url><loc>https://mention.earth/p/2</loc></url>');
    expect(renderUrlSet([{ loc: 'https://mention.earth/p/2' }])).not.toContain('xmlns:image');
  });

  it('names a post sitemap by the period its posts were stored in, and a starter pack sitemap by its kind', () => {
    expect(shardPath('posts', { bucket: NATIVE_SITEMAP_BUCKET, page: 0, period: '2026-12' })).toBe(
      '/sitemaps/posts-00-2026-12-0.xml',
    );
    expect(shardPath('starter-packs', { bucket: NATIVE_SITEMAP_BUCKET, page: 0 })).toBe(
      '/sitemaps/starter-packs-00-0.xml',
    );
    const xml = renderSitemapIndex({
      profiles: [],
      posts: [{ bucket: 0, page: 0, period: '2026-12', lastmod: '2026-12-06' }],
      'starter-packs': [{ bucket: 0, page: 0 }],
    });
    expect(xml).toContain('https://mention.earth/sitemaps/posts-00-2026-12-0.xml');
    expect(xml).toContain('https://mention.earth/sitemaps/starter-packs-00-0.xml');
  });

  it('lists the bounded remote shard in the index, and bounds it to a few thousand URLs', () => {
    expect(shardPath('remote', { bucket: NATIVE_SITEMAP_BUCKET, page: 0 })).toBe(
      '/sitemaps/remote-00-0.xml',
    );
    const xml = renderSitemapIndex({
      profiles: [],
      posts: [],
      remote: [{ bucket: 0, page: 0, lastmod: '2026-12-20T09:00:00.000Z' }],
    });
    expect(xml).toContain(
      '<sitemap><loc>https://mention.earth/sitemaps/remote-00-0.xml</loc><lastmod>2026-12-20T09:00:00.000Z</lastmod></sitemap>',
    );
    // A catalog built before the shard existed lists none.
    expect(renderSitemapIndex({ profiles: [], posts: [] })).not.toContain('remote');

    expect(REMOTE_SITEMAP_URL_CAP).toBeGreaterThanOrEqual(5_000);
    expect(REMOTE_SITEMAP_URL_CAP).toBeLessThanOrEqual(10_000);
    expect(REMOTE_SITEMAP_MAX_PROFILES).toBeLessThan(REMOTE_SITEMAP_URL_CAP);
  });

  it('names a post by the UTC month it was published, and nothing without a date', () => {
    expect(postPeriod('2026-11-25T16:51:08.669Z')).toBe('2026-11');
    expect(postPeriod(new Date('2026-11-30T23:59:59Z'))).toBe('2026-11');
    expect(postPeriod(Date.UTC(2026, 7, 4, 15))).toBe('2026-08');
    expect(postPeriod(null)).toBeUndefined();
    expect(postPeriod('not a date')).toBeUndefined();
  });

  it('names Mention’s own pages with fixed-width stable paths', () => {
    expect(shardPath('posts', { bucket: NATIVE_SITEMAP_BUCKET, page: 0 })).toBe(
      '/sitemaps/posts-00-0.xml',
    );
    expect(shardPath('profiles', { bucket: NATIVE_SITEMAP_BUCKET, page: 2 })).toBe(
      '/sitemaps/profiles-00-2.xml',
    );
  });

  it('states a lastmod as a date alone when asked to', () => {
    const lastModified = '2026-11-30T12:34:56.000Z';
    expect(
      renderUrlSet([{ loc: 'https://mention.earth/p/1', lastModified, dayPrecision: true }]),
    ).toContain('<lastmod>2026-11-30</lastmod>');
  });

  it('fails closed before a child sitemap exceeds the protocol URL limit', () => {
    const urls = Array.from({ length: SITEMAP_URL_LIMIT + 1 }, (_, index) => ({
      loc: `https://mention.earth/p/${index}`,
    }));
    expect(() => renderUrlSet(urls)).toThrow('Sitemap URL limit exceeded');
  });
});

describe('the video sitemap', () => {
  it("lists each watch page's video with Google's video extension, escaped", () => {
    const xml = renderVideoUrlSet([
      {
        loc: 'https://mention.earth/watch/1',
        lastModified: '2026-12-01T10:00:00.000Z',
        title: 'Tom & Jerry <3',
        description: 'A chase',
        thumbnail: 'https://cloud.oxy.so/v?variant=w320&x=1',
        content: 'https://cloud.oxy.so/v',
        player: 'https://mention.earth/embed/1',
        durationSec: 65.4,
        publishedAt: '2026-11-30T10:00:00.000Z',
      },
    ]);
    expect(xml).toContain('xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"');
    expect(xml).toContain(
      '<url><loc>https://mention.earth/watch/1</loc><lastmod>2026-12-01T10:00:00.000Z</lastmod><video:video>',
    );
    expect(xml).toContain(
      '<video:thumbnail_loc>https://cloud.oxy.so/v?variant=w320&amp;x=1</video:thumbnail_loc>',
    );
    expect(xml).toContain('<video:title>Tom &amp; Jerry &lt;3</video:title>');
    expect(xml).toContain('<video:content_loc>https://cloud.oxy.so/v</video:content_loc>');
    expect(xml).toContain('<video:player_loc>https://mention.earth/embed/1</video:player_loc>');
    expect(xml).toContain('<video:duration>65</video:duration>');
    expect(xml).toContain(
      '<video:publication_date>2026-11-30T10:00:00.000Z</video:publication_date>',
    );
  });

  it('lists a catalog film at its page, with no player', () => {
    const xml = renderVideoUrlSet([
      {
        loc: 'https://mention.earth/watch/pendatang',
        title: 'Pendatang',
        description: 'A family.',
        thumbnail: 'https://cloud.oxy.so/backdrop',
        content: 'https://cloud.oxy.so/film',
        familyFriendly: false,
      },
    ]);
    expect(xml).not.toContain('<video:player_loc>');
    expect(xml).not.toContain('<video:restriction');
    expect(xml).toContain('<video:family_friendly>no</video:family_friendly>');
  });

  it('shows a film by its first full-size landscape image, else the first there is', () => {
    const image = (url: string, width?: number) => ({
      url,
      thumbUrl: url,
      ...(width ? { width } : {}),
    });
    const film = (images: object) =>
      ({ video: { url: 'https://cloud.oxy.so/film' }, ...images }) as Parameters<
        typeof filmSitemapThumbnail
      >[0];
    expect(
      filmSitemapThumbnail(
        film({ cardLandscape: image('card', 640), backdrop: image('backdrop', 1920) }),
      ),
    ).toBe('backdrop');
    expect(
      filmSitemapThumbnail(film({ cardLandscape: image('card', 640), poster: image('poster') })),
    ).toBe('card');
  });

  it('is named in the index only when the build listed a video', () => {
    const base = { profiles: [], posts: [] };
    expect(renderSitemapIndex(base)).not.toContain('videos.xml');
    expect(
      renderSitemapIndex({ ...base, videos: { lastmod: '2026-12-01T10:00:00.000Z' } }),
    ).toContain(
      '<sitemap><loc>https://mention.earth/sitemaps/videos.xml</loc><lastmod>2026-12-01T10:00:00.000Z</lastmod></sitemap>',
    );
  });
});
