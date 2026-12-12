import { describe, expect, it } from 'bun:test';
import type { HydratedPost } from '@mention/shared-types';
import {
  TIMELINE_STYLE,
  drawsAsTimelineRow,
  firstPaintFontUrl,
  injectPrerender,
  prerenderHideHtml,
  prerenderListPost,
  prerenderPost,
  prerenderStyle,
  renderPostList,
  renderPrerenderPost,
  renderTimelineFrame,
  renderTimelineRows,
  richText,
  shellRemovesFirstFrame,
} from '../services/webshell/prerender';

/**
 * The first frame: the page's own words, author and media in the initial HTML,
 * as a layer the app removes once its route has committed the same content.
 */

const post = {
  id: 'p1',
  user: {
    id: 'u1',
    username: 'nate',
    name: { displayName: 'Nate <script>' },
    avatar: 'https://cdn.example/a.png',
  },
  content: {
    text: 'Read https://example.com/x, then #Cats and <b>this</b>',
    media: [
      {
        id: 'm1',
        type: 'image',
        url: 'https://cdn.example/m1.jpg',
        thumbUrl: 'https://cdn.example/m1.jpg?variant=w320',
        width: 1600,
        height: 900,
        alt: 'A dog in the snow',
      },
      { id: 'm2', type: 'image', thumbUrl: 'https://cdn.example/m2.jpg?variant=w320' },
    ],
  },
  metadata: { createdAt: '2026-11-21T11:04:00.000Z' },
  engagement: { likes: 3, downvotes: 0, reposts: 1, replies: 2 },
} as unknown as HydratedPost;

describe('the first frame of a post', () => {
  const html = renderPrerenderPost(prerenderPost(post), '/p/p1');

  it('names the author with a link to their profile, escaped', () => {
    expect(html).toContain('<h1 class="mp-name"><a href="/@nate">Nate &lt;script&gt;</a></h1>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('@nate');
  });

  it("shows the post's words with real links, someone else's link not vouched for", () => {
    expect(html).toContain(
      '<a href="https://example.com/x" rel="nofollow ugc noopener" target="_blank">example.com/x</a>,',
    );
    expect(html).toContain('<a href="/hashtag/cats">#Cats</a>');
    expect(html).toContain('&lt;b&gt;this&lt;/b&gt;');
  });

  it("links a bare domain, opens this app's own links here and shows a long link short, as X does", () => {
    expect(richText('Ya disponible en mention.org.')).toBe(
      'Ya disponible en <a href="/">mention.org</a>.',
    );
    expect(richText('https://mention.org/@nate and go.dev/doc')).toBe(
      '<a href="/@nate">mention.org/@nate</a> and <a href="https://go.dev/doc" rel="nofollow ugc noopener" target="_blank">go.dev/doc</a>',
    );
    expect(richText('https://www.example.com/a/very/long/path/to/a/page')).toContain(
      '>example.com/a/very/long/pat…</a>',
    );
    expect(richText('someone@mention.org Node.js')).toBe('someone@mention.org Node.js');
  });

  it("shows the media at the card's URL with its alt text, the first one eagerly, the box reserved", () => {
    expect(html).toContain(
      'src="https://cdn.example/m1.jpg?variant=w320" alt="A dog in the snow" fetchpriority="high" loading="eager"',
    );
    // No author alt: a description, never an image without one.
    expect(html).toContain('alt="Image by Nate &lt;script&gt;" loading="lazy"');
    expect(html).toContain('aspect-ratio:1.7778');
  });

  it('carries the time and the counts row the app shows', () => {
    expect(html).toContain('<time datetime="2026-11-21T11:04:00.000Z">');
    expect(html).toContain('<b>3</b> likes');
    expect(html).toContain('<b>1</b> repost');
    // The reply count the structured data states (`CommentAction`) is printed too.
    expect(html).toContain('<b>2</b> replies');
    expect(html).not.toContain('quotes');
  });
});

describe('the first frame of a quote', () => {
  it('draws none of the quoted post as the author’s own', () => {
    const quoted = {
      content: {
        text: 'the quoted words',
        media: [{ id: 'q', type: 'image', url: 'https://cdn.example/quoted.jpg' }],
      },
    };
    const frame = prerenderPost({
      ...post,
      content: { text: '' },
      originalPost: quoted,
      quotedPost: quoted,
    } as unknown as HydratedPost);

    expect(frame.text).toBe('');
    expect(frame.media).toEqual([]);
  });
});

describe('the layer in the document', () => {
  it('goes before #root, so the app boots underneath it untouched', () => {
    const doc = injectPrerender(
      '<html><body><div id="root"></div></body></html>',
      '<div id="mention-prerender"></div>',
    );
    expect(doc).toBe(
      '<html><body><div id="mention-prerender"></div><div id="root"></div></body></html>',
    );
    expect(injectPrerender('<html><body><div id="root"></div></body></html>', '')).toBe(
      '<html><body><div id="root"></div></body></html>',
    );
  });

  it("uses the document's preloaded Inter without swapping it in late", () => {
    const shell =
      '<link rel="preload" href="/assets/Inter.abc.woff2" as="font" type="font/woff2" crossorigin data-first-paint-font>';
    expect(firstPaintFontUrl(shell)).toBe('/assets/Inter.abc.woff2');
    expect(prerenderStyle('/assets/Inter.abc.woff2')).toContain('font-display:optional');
    expect(prerenderStyle()).not.toContain('@font-face');
  });
});

describe('the words of the frame', () => {
  it('draws **bold** as the app does', () => {
    const page = prerenderPost({
      ...post,
      content: { text: 'Plain **strong words** end' },
    } as HydratedPost);
    expect(renderPrerenderPost(page, '/p/p1')).toContain('Plain <strong>strong words</strong> end');
  });
});

describe('the rollout', () => {
  it('adds the layer only to a release that removes it', () => {
    expect(
      shellRemovesFirstFrame('<head><meta name="mention-first-frame" content="1" /></head>'),
    ).toBe(true);
    expect(shellRemovesFirstFrame('<head><meta charset="utf-8"></head>')).toBe(false);
  });
});

describe('the frame is for crawlers and readers without JavaScript', () => {
  it('is hidden from every browser that runs scripts by a style, never by an inline script', () => {
    expect(prerenderHideHtml()).toContain(
      `<style id="seo-prerender-hide">#mention-prerender{display:none!important}</style>`,
    );
    expect(prerenderHideHtml()).toContain(
      '<noscript><style>#mention-prerender{display:block!important}</style></noscript>',
    );
    expect(prerenderHideHtml()).not.toContain('<script');
  });
});

describe('the replies of a post frame', () => {
  it('live inside the prerender container, so hiding it hides them and nothing else paints', () => {
    const reply = {
      path: '/p/r1',
      author: { name: 'Ana', handle: 'ana', profilePath: '/@ana' },
      text: 'a reply',
      createdAt: '2026-12-01T10:00:00.000Z',
    };
    const html = renderPrerenderPost(prerenderPost(post), '/p/p1', [reply]);

    const open = html.indexOf('<div id="mention-prerender"');
    const heading = html.indexOf('<h2 class="mp-heading">Replies</h2>');
    expect(open).toBe(0);
    expect(heading).toBeGreaterThan(open);
    expect(html.endsWith('</main></div>')).toBe(true);
    // One container, nothing rendered after it.
    expect(html.match(/<div id="mention-prerender"/g)).toHaveLength(1);
  });
});

describe('a list of posts', () => {
  const item = (path: string, indexed?: boolean) => ({
    path,
    author: { name: 'Nate', handle: 'nate', profilePath: '/@nate', avatar: null },
    text: 'hello',
    createdAt: '2026-12-01T10:00:00.000Z',
    ...(indexed === undefined ? {} : { indexed }),
  });

  it('never gives a crawler a followable link to a post whose page is noindex', () => {
    const html = renderPostList(
      [item('/p/indexed'), item('/p/explicit', true), item('/p/thin', false)],
      'Posts',
    );

    expect(html).toContain('<a href="/p/indexed">');
    expect(html).toContain('<a href="/p/explicit">');
    expect(html).toContain('<a href="/p/thin" rel="nofollow">');
  });
});

/**
 * The homepage's timeline frame (`homeFrame`): the For You page a signed-out reader is answered with, drawn as the app's Home draws its
 * rows. It stops at the first post the app draws in another shape, so every row is where the app's is.
 */
describe('timeline frame', () => {
  const row = (id: string, extra: Record<string, unknown> = {}) =>
    ({
      ...post,
      id,
      content: {
        text: `post ${id}`,
        media: [
          { type: 'video', posterUrl: `https://cdn.example/${id}.jpg`, width: 1920, height: 1080 },
        ],
      },
      ...extra,
    }) as unknown as HydratedPost;

  it('draws a plain post and one picture; never a gated, boosted, quoting, polled or multi-picture one', () => {
    expect(drawsAsTimelineRow(row('a'))).toBe(true);
    expect(drawsAsTimelineRow(row('b', { metadata: { isSensitive: true } }))).toBe(false);
    expect(drawsAsTimelineRow(row('c', { metadata: { spoilerText: 'cw' } }))).toBe(false);
    expect(drawsAsTimelineRow(row('d', { boost: { user: post.user } }))).toBe(false);
    expect(drawsAsTimelineRow(row('e', { quotedPost: { id: 'q' } }))).toBe(false);
    expect(drawsAsTimelineRow(row('f', { content: { text: 'poll', poll: { options: [] } } }))).toBe(
      false,
    );
    expect(
      drawsAsTimelineRow(
        row('g', { content: { text: 'two', media: [{ url: 'x' }, { url: 'y' }] } }),
      ),
    ).toBe(false);
  });

  it("draws each row's first picture at the URL the app asks for, the first asked for first, a video at 16:9", () => {
    const rows = [prerenderListPost(row('a')), prerenderListPost(row('b'))].flatMap((r) =>
      r ? [r] : [],
    );
    const html = renderTimelineFrame(renderTimelineRows(rows), 'For You');
    expect(html).toContain('data-mention-prerender="timeline"');
    expect(html).toContain('<span class="mp-tab-on">For You</span>');
    expect(html).toContain(
      'src="https://cdn.example/a.jpg" alt="Video by Nate &lt;script&gt;" fetchpriority="high" loading="eager"',
    );
    expect(html).toContain(
      'src="https://cdn.example/b.jpg" alt="Video by Nate &lt;script&gt;" loading="lazy"',
    );
    expect(html).toContain('aspect-ratio:1.7778;width:min(calc(100% - 4px),747px)');
    expect(html).not.toContain('<script>');
    expect(TIMELINE_STYLE).toContain('.mp-row-text{margin:4px 0 0;font-size:15px;line-height:20px');
  });
});
