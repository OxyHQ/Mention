import { describe, expect, it } from 'bun:test';
import type { HydratedPost } from '@mention/shared-types';
import { config } from '../config';
import { buildOgMetaHtml } from '../services/webshell/webShellRenderer';
import {
  EMBED_CSP,
  isoDuration,
  mapVideoPageOg,
  oembedPostId,
  renderEmbedPage,
  renderEmbedUnavailable,
  type VideoFacts,
  videoFactsOf,
  videoOembed,
} from '../services/webshell/videoPage';

const ORIGIN = config.web.origin;

const VIDEO = {
  id: 'm1',
  type: 'video',
  url: 'https://cloud.oxy.so/v1',
  posterUrl: 'https://cloud.oxy.so/v1?variant=w1280',
  mime: 'video/mp4',
  width: 1920,
  height: 1080,
  durationSec: 65.4,
  alt: 'A dog catches a frisbee',
} as const;

function post(overrides: Partial<HydratedPost> = {}): HydratedPost {
  return {
    id: 'p1',
    user: { id: 'u1', username: 'nate', name: { displayName: 'Nate' } },
    content: { text: 'Look at   this catch', media: [VIDEO] },
    engagement: { likes: 12, views: 340, replies: 1, reposts: 0 },
    metadata: { createdAt: '2026-12-01T10:00:00.000Z' },
    ...overrides,
  } as unknown as HydratedPost;
}

function facts(overrides: Partial<VideoFacts> = {}): VideoFacts {
  const read = videoFactsOf(post(), 'p1');
  if (!read) throw new Error('no video');
  return { ...read, ...overrides };
}

describe('videoFactsOf', () => {
  it("reads the post's first playable video, its words and its counts", () => {
    expect(videoFactsOf(post(), 'p1')).toEqual({
      postId: 'p1',
      title: 'Look at this catch',
      author: 'Nate',
      authorUrl: `${ORIGIN}/@nate`,
      text: 'Look at this catch',
      alt: 'A dog catches a frisbee',
      url: VIDEO.url,
      mime: 'video/mp4',
      poster: VIDEO.posterUrl,
      width: 1920,
      height: 1080,
      durationSec: 65.4,
      uploadDate: '2026-12-01T10:00:00.000Z',
      views: 340,
      likes: 12,
      canonicalKind: 'watch',
    });
  });

  it('reads the video its canonical page plays: the first wide one at Watch, else the first tall one at Clips', () => {
    const tall = {
      ...VIDEO,
      id: 'm0',
      url: 'https://cloud.oxy.so/tall',
      width: 1080,
      height: 1920,
    };
    const mixed = videoFactsOf(post({ content: { media: [tall, VIDEO] } } as never), 'p1');
    expect([mixed?.url, mixed?.canonicalKind]).toEqual([VIDEO.url, 'watch']);
    const tallOnly = videoFactsOf(post({ content: { media: [tall] } } as never), 'p1');
    expect([tallOnly?.url, tallOnly?.canonicalKind]).toEqual([
      'https://cloud.oxy.so/tall',
      'clips',
    ]);
  });

  it('is null for a post with no video, or a video with no still frame', () => {
    expect(videoFactsOf(post({ content: { text: 'just words' } } as never), 'p1')).toBeNull();
    expect(
      videoFactsOf(
        post({ content: { media: [{ ...VIDEO, posterUrl: undefined }] } } as never),
        'p1',
      ),
    ).toBeNull();
  });

  it("names a wordless video by its author, and a boost carries its original's video", () => {
    expect(videoFactsOf(post({ content: { media: [VIDEO] } } as never), 'p1')?.title).toBe(
      'Video by Nate',
    );
    const boost = post({
      content: {},
      originalPost: post({ user: { id: 'u2', username: 'ana', name: {} } } as never),
    } as never);
    const read = videoFactsOf(boost, 'b1');
    expect(read?.author).toBe('@ana');
    expect(read?.url).toBe(VIDEO.url);
    // A boost repeats its original: it has no video page of its own.
    expect(read?.canonicalKind).toBeUndefined();
  });
});

describe('isoDuration', () => {
  it('states whole seconds as ISO 8601', () => {
    expect(isoDuration(65.4)).toBe('PT1M5S');
    expect(isoDuration(3600)).toBe('PT1H');
    expect(isoDuration(3725)).toBe('PT1H2M5S');
    expect(isoDuration(0.2)).toBe('PT1S');
  });
});

describe('mapVideoPageOg', () => {
  it('describes an indexed watch page as a video, with its player, oEmbed and VideoObject', () => {
    const og = mapVideoPageOg(facts(), 'watch', { indexed: true });
    expect(og.title).toBe('Look at this catch — Nate on Mention');
    expect(og.description).toBe('Look at this catch');
    expect(og.url).toBe(`${ORIGIN}/watch/p1`);
    expect(og.type).toBe('video.other');
    expect(og.robots).toBe('index,follow');
    expect(og.omitCanonical).toBeUndefined();

    const html = buildOgMetaHtml(og);
    expect(html).toContain('property="og:type" content="video.other"');
    expect(html).toContain(`rel="canonical" href="${ORIGIN}/watch/p1"`);
    expect(html).toContain(`property="og:video" content="${VIDEO.url}"`);
    expect(html).toContain(`property="og:video:secure_url" content="${VIDEO.url}"`);
    expect(html).toContain('property="og:video:type" content="video/mp4"');
    expect(html).toContain('property="og:video:width" content="1920"');
    expect(html).toContain('property="og:video:height" content="1080"');
    expect(html).toContain(`property="og:image" content="${ORIGIN}/watch/p1/share.jpg"`);
    expect(html).toContain('property="og:image:width" content="1200"');
    expect(html).toContain('name="twitter:card" content="player"');
    expect(html).toContain(`name="twitter:player" content="${ORIGIN}/embed/p1"`);
    expect(html).toContain('name="twitter:player:width" content="1920"');
    expect(html).toContain('name="twitter:player:height" content="1080"');
    expect(html).toContain(
      `rel="alternate" type="application/json+oembed" href="${ORIGIN}/oembed?url=${encodeURIComponent(`${ORIGIN}/watch/p1`)}&amp;format=json"`,
    );

    expect(og.jsonLd).toEqual({
      '@context': 'https://schema.org',
      '@type': 'VideoObject',
      name: 'Look at this catch',
      description: 'Look at this catch',
      thumbnailUrl: [VIDEO.posterUrl],
      uploadDate: '2026-12-01T10:00:00.000Z',
      duration: 'PT1M5S',
      contentUrl: VIDEO.url,
      embedUrl: `${ORIGIN}/embed/p1`,
      url: `${ORIGIN}/watch/p1`,
      author: { '@type': 'Person', name: 'Nate', url: `${ORIGIN}/@nate` },
      interactionStatistic: [
        {
          '@type': 'InteractionCounter',
          interactionType: 'https://schema.org/WatchAction',
          userInteractionCount: 340,
        },
        {
          '@type': 'InteractionCounter',
          interactionType: 'https://schema.org/LikeAction',
          userInteractionCount: 12,
        },
      ],
    });
  });

  it('names the watch page as the canonical of the clips page', () => {
    const clips = mapVideoPageOg(facts(), 'clips', { indexed: true });
    expect(clips.url).toBe(`${ORIGIN}/watch/p1`);
    expect(buildOgMetaHtml(clips)).toContain(`rel="canonical" href="${ORIGIN}/watch/p1"`);
  });

  it('names the clips page as the canonical of a tall-only video, from either page', () => {
    const tall = facts({ width: 1080, height: 1920, canonicalKind: 'clips' });
    const clips = mapVideoPageOg(tall, 'clips', { indexed: true });
    expect(clips.robots).toBe('index,follow');
    expect(buildOgMetaHtml(clips)).toContain(`rel="canonical" href="${ORIGIN}/clips/p1"`);
    expect(clips.player).toEqual({ url: `${ORIGIN}/embed/p1`, width: 1080, height: 1920 });
    const watch = mapVideoPageOg(tall, 'watch', { indexed: true });
    expect(watch.url).toBe(`${ORIGIN}/clips/p1`);
    expect(renderEmbedPage(tall)).toContain(`href="${ORIGIN}/clips/p1"`);
  });

  it('is noindex with no canonical for a video with no page of its own (a boost)', () => {
    const boost = facts({ canonicalKind: undefined });
    const clips = mapVideoPageOg(boost, 'clips', { indexed: true });
    expect(clips.robots).toBe('noindex,follow');
    expect(buildOgMetaHtml(clips)).not.toContain('rel="canonical"');
  });

  it('is noindex with no canonical when its post is not indexed', () => {
    const og = mapVideoPageOg(facts(), 'clips', { indexed: false });
    expect(og.robots).toBe('noindex,follow');
    expect(og.url).toBe(`${ORIGIN}/clips/p1`);
    expect(buildOgMetaHtml(og)).not.toContain('rel="canonical"');
  });

  it('leaves out the counts an author hid', () => {
    const og = mapVideoPageOg(facts({ views: null, likes: null }), 'watch', { indexed: true });
    expect(og.jsonLd?.interactionStatistic).toBeUndefined();
  });

  it('escapes what the author wrote', () => {
    const og = mapVideoPageOg(facts({ title: '"><script>x', text: '"><script>x' }), 'watch', {
      indexed: true,
    });
    const html = buildOgMetaHtml(og);
    expect(html).not.toContain('"><script>x');
    expect(html).toContain('&quot;&gt;&lt;script&gt;x');
  });
});

describe('videoOembed', () => {
  it('is a video document whose html frames the player', () => {
    expect(videoOembed(facts())).toEqual({
      version: '1.0',
      type: 'video',
      provider_name: 'Mention',
      provider_url: `${ORIGIN}/`,
      title: 'Look at this catch',
      author_name: 'Nate',
      author_url: `${ORIGIN}/@nate`,
      html: `<iframe src="${ORIGIN}/embed/p1" width="1920" height="1080" title="Look at this catch — Nate" frameborder="0" allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowfullscreen></iframe>`,
      width: 1920,
      height: 1080,
      thumbnail_url: VIDEO.posterUrl,
      thumbnail_width: 1280,
      thumbnail_height: 720,
      cache_age: 3600,
    });
  });

  it('fits maxwidth and maxheight, keeping the aspect ratio', () => {
    const doc = videoOembed(facts(), { width: 640 });
    expect([doc.width, doc.height]).toEqual([640, 360]);
    const tall = videoOembed(facts({ width: 1080, height: 1920 }), { width: 640, height: 480 });
    expect([tall.width, tall.height]).toEqual([270, 480]);
  });
});

describe('oembedPostId', () => {
  it("reads a post id from the web origin's video, player and post URLs", () => {
    expect(oembedPostId(`${ORIGIN}/watch/abc`)).toBe('abc');
    expect(oembedPostId(`${ORIGIN}/clips/abc?mediaIndex=0`)).toBe('abc');
    expect(oembedPostId(`${ORIGIN}/embed/abc`)).toBe('abc');
    expect(oembedPostId(`${ORIGIN}/p/abc/`)).toBe('abc');
  });

  it('refuses another host, another path and anything that is no URL', () => {
    expect(oembedPostId(`https://www.${new URL(ORIGIN).hostname}/watch/abc`)).toBe('abc');
    expect(oembedPostId('https://evil.example/watch/abc')).toBeNull();
    expect(oembedPostId(`https://evil.${new URL(ORIGIN).hostname}.example/watch/abc`)).toBeNull();
    expect(oembedPostId(`${ORIGIN}/@nate`)).toBeNull();
    expect(oembedPostId(`${ORIGIN}/watch/abc/more`)).toBeNull();
    expect(oembedPostId('javascript:alert(1)')).toBeNull();
    expect(oembedPostId('not a url')).toBeNull();
    expect(oembedPostId(undefined)).toBeNull();
  });
});

describe('the player page', () => {
  it('is the video with its still frame and a link to its page, and runs no script', () => {
    const html = renderEmbedPage(facts());
    expect(html).toContain(`src="${VIDEO.url}"`);
    expect(html).toContain('poster="https://cloud.oxy.so/v1?variant=w1280"');
    expect(html).toContain(`href="${ORIGIN}/watch/p1"`);
    expect(html).toContain('Watch on Mention');
    expect(html).toContain('name="robots" content="noindex"');
    expect(html).not.toContain('<script');
    // A video with no page of its own (a boost's) is watched on its post's page.
    expect(renderEmbedPage(facts({ canonicalKind: undefined }))).toContain(`href="${ORIGIN}/p/p1"`);
  });

  it('shows the money behind a boosted post as a link to the post', () => {
    expect(renderEmbedPage(facts())).not.toContain('class="boost"');
    const html = renderEmbedPage(facts(), { currency: 'EUR', amount: 12.5 });
    expect(html).toContain(`<a class="boost" href="${ORIGIN}/p/p1"`);
    expect(html).toContain('aria-label="Boost, €12.50 received"');
    expect(html).toContain('</svg>€12.50</a>');
    // Money left below a cent is still money.
    expect(renderEmbedPage(facts(), { currency: 'EUR', amount: 0.002 })).toContain('€0.01</a>');
  });

  it('may be framed by anyone, and loads nothing but media and images', () => {
    expect(EMBED_CSP).toContain('frame-ancestors *');
    expect(EMBED_CSP).toContain("default-src 'none'");
    expect(EMBED_CSP).not.toContain('script-src');
  });

  it('is a sentence and a link when the video cannot be shown', () => {
    const html = renderEmbedUnavailable('p<1', 'This video is unavailable.');
    expect(html).toContain('This video is unavailable.');
    expect(html).toContain(`href="${ORIGIN}/p/p%3C1"`);
    expect(html).not.toContain('<video');
  });
});
