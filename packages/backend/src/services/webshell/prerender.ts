/**
 * The first frame of a public page, server-rendered: a post and its replies, and
 * the lists of the home, hashtag, channel and profile pages.
 *
 * WHY: the document's body was `<div id="root"></div>` and nothing else, for
 * every reader and every crawler, until the 1.5 MB common chunk had run —
 * Lighthouse's mobile profile measured FCP ~12 s and LCP ~16 s on a post
 * (2026-11-28), and a crawler that does not run the app saw no post at all.
 *
 * WHAT: a readable page — the post's author (linked), its words (with their
 * links), its media (with alt text and their box reserved), its time and
 * counts — in the initial HTML, laid
 * out like the app's own mobile screen and painted with the theme the document
 * already chose (`--background`, `--foreground`, … from the theme prepaint).
 *
 * A local profile whose design the server can reproduce is painted in its
 * OWNER's colour with their banner (`prerenderProfile.ts`); every other page
 * here is a plain readable one in the document's theme.
 *
 * HOW IT HANDS OVER (no flash): it is a fixed layer OVER `#root`, not inside it,
 * because React's first commit clears whatever the container holds and the app
 * first draws its loading states. The app keeps booting underneath, untouched.
 * When the route has committed the same content (`<SEO ready>`), the app
 * removes the layer (`frontend/lib/prerender.ts`) with a short fade. A reader
 * without JavaScript keeps the layer: it scrolls, and every link is a real
 * `<a href>`.
 *
 * WHAT IT NEVER SHOWS: only a page the web shell already decided to render for
 * anyone (public, published, visible author, not gated by a content warning) is
 * prerendered — the same verdicts the head metadata uses, from the same
 * request. A gated post, an unavailable or private one, gets no layer at all.
 * Nothing here is viewer-relative: the document is publicly cached.
 */
import type { HydratedPost } from '@mention/shared-types';
import {
  displayUrl,
  scanTextEntities,
  toOpenableUrl,
  toReaderText,
  trimUrlTrailingPunctuation,
} from '@mention/shared-types/textEntities';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { canonicalFederationHost } from '@oxy.so/federation';
import { config } from '../../config';
import { resolveMediaRef } from '../../utils/mediaResolver';
import {
  langAttribute,
  type PageLanguage,
  pageLinkCopy,
  renderCrumbs,
  renderSiteFooter,
} from './publicPageLinks';
import { canonicalProfilePath, cutAtWord, escapeHtml } from './webShellRenderer';

/** The element the app removes once its own route has committed. */
export const PRERENDER_ELEMENT_ID = 'mention-prerender';

/** What a post's first frame shows. Plain data, cached with the page's card. */
export interface PrerenderPost {
  author: { name: string; handle: string | null; profilePath: string | null; avatar?: string };
  text: string;
  lang?: string;
  media: { url: string; alt?: string; width?: number; height?: number; video?: boolean }[];
  createdAt?: string;
  counts: {
    likes?: number;
    reposts?: number;
    replies?: number;
    quotes?: number;
    saves?: number;
  };
  /** A remote account's post: its page on the origin server, linked visibly. */
  originUrl?: string;
}

const AVATAR_VARIANT = 'w96';

/** An avatar reference as an image URL on one of our origins, at `variant`. */
export function avatarUrl(avatar: unknown, variant = AVATAR_VARIANT): string | undefined {
  if (typeof avatar !== 'string' || !avatar) return undefined;
  const resolved = resolveMediaRef(avatar);
  const url = resolved.thumbUrl ?? resolved.url;
  if (!url) return undefined;
  // An Oxy file id resolves to the CDN; ask for the avatar rung.
  return url.includes('variant=') ? url.replace(/variant=[^&]+/, `variant=${variant}`) : url;
}

/** A post's author as a frame names and links them. */
function prerenderAuthor(user: HydratedPost['user']): PrerenderPost['author'] {
  const handle = getNormalizedUserHandle(user);
  return {
    name: user.name?.displayName?.trim() || (handle ? `@${handle}` : 'Someone'),
    handle,
    profilePath: handle ? canonicalProfilePath({ username: handle }) : null,
    avatar: avatarUrl(user.avatar),
  };
}

/** One post as a list on a page shows it: its words, who wrote them and when. */
export interface PrerenderListPost {
  path: string;
  author: PrerenderPost['author'];
  text: string;
  lang?: string;
  createdAt?: string;
  /**
   * False for a post whose own page is `noindex` (a thin remote one): its link
   * is `rel="nofollow"`, so a list never points a crawler at a page it must not
   * index. Absent reads as indexed.
   */
  indexed?: boolean;
  /** Its first picture (a video's poster), at the URL the app's row asks for: a timeline's row draws it. */
  media?: PrerenderPost['media'][number];
  /** False for a post the app's row draws in another shape (`drawsAsTimelineRow`): a timeline frame stops before it. */
  timelineRow?: false;
  /** The post its author pinned: the profile's posts tab draws it first, under "Pinned". */
  pinned?: boolean;
  /** The likes and reposts its row prints: a post page's replies, whose `comment`s state the same. */
  counts?: { likes?: number; reposts?: number };
}

/** A list's language needs at least this many posts that say theirs. */
const LIST_LANGUAGE_MIN_POSTS = 3;
/** And this share of them in one language. */
const LIST_LANGUAGE_SHARE = 0.6;

/**
 * The language most of a list's posts are written in (their primary subtag: `es` for `es-MX`), the
 * language of a page that is that list (a profile, a hashtag); `undefined` when too few say theirs or
 * none holds {@link LIST_LANGUAGE_SHARE} of them, so the page keeps the app's own.
 */
export function dominantLanguage(
  posts: readonly Pick<PrerenderListPost, 'lang'>[],
): string | undefined {
  const counts = new Map<string, number>();
  let said = 0;
  for (const post of posts) {
    const primary = post.lang?.trim().split(/[-_]/)[0]?.toLowerCase();
    if (!primary || !/^[a-z]{2,3}$/.test(primary)) continue;
    said += 1;
    counts.set(primary, (counts.get(primary) ?? 0) + 1);
  }
  if (said < LIST_LANGUAGE_MIN_POSTS) return undefined;
  let best: string | undefined;
  let most = 0;
  for (const [lang, count] of counts) {
    if (count > most) {
      best = lang;
      most = count;
    }
  }
  return best && most / said >= LIST_LANGUAGE_SHARE ? best : undefined;
}

/** How much of a post a list shows; its page has all of it. */
const LIST_TEXT_LENGTH = 500;

/** A hydrated post as a list item, or nothing when its author did not resolve. */
export function prerenderListPost(post: HydratedPost): PrerenderListPost | null {
  const author = prerenderAuthor(post.user);
  if (!author.handle) return null;
  const text = toReaderText(post.content?.text?.trim() || '').trim();
  const [media] = (post.content?.media ?? []).flatMap(frameMedia);
  return {
    path: postPath(String(post.id)),
    author,
    text: cutAtWord(text, LIST_TEXT_LENGTH),
    lang: post.content?.textLang || post.metadata?.language || undefined,
    createdAt: post.metadata?.createdAt,
    ...(media ? { media } : {}),
    ...(drawsAsTimelineRow(post) ? {} : { timelineRow: false as const }),
  };
}

/**
 * The rows a timeline frame draws from `posts`: up to `limit`, stopping before the first the app draws in another shape, so every
 * row is where the app's is.
 */
export function timelineRows(
  posts: readonly PrerenderListPost[],
  limit: number,
): PrerenderListPost[] {
  const stop = posts.findIndex((post) => post.timelineRow === false);
  return posts.slice(0, Math.min(limit, stop < 0 ? posts.length : stop));
}

/**
 * Whether a timeline's frame draws `post` as the app's row does: its words and at most one picture, nothing the app gates or
 * draws in another shape (a content warning or a sensitive post, a boost or a repost's header, a quote, a poll, an article, a link card, an
 * event, a room, a gallery…). A timeline frame stops at the first post it cannot draw, so every row below it is where the app's is.
 */
export function drawsAsTimelineRow(post: HydratedPost): boolean {
  const content = post.content;
  const metadata = post.metadata as { isSensitive?: boolean; spoilerText?: string } | undefined;
  if (metadata?.isSensitive || metadata?.spoilerText?.trim()) return false;
  if (
    post.repost ||
    post.boost ||
    post.originalPost ||
    post.quotedPost ||
    post.quotedPostUnavailable
  )
    return false;
  if (!content || (content.media?.length ?? 0) > 1) return false;
  if (content.media?.some((item) => (item as { isSensitive?: boolean }).isSensitive)) return false;
  const shaped = [
    'poll',
    'pollId',
    'article',
    'event',
    'room',
    'podcast',
    'job',
    'linkUrl',
    'sources',
    'commerce',
    'location',
    'title',
  ];
  return !shaped.some((key) => {
    const value = (content as Record<string, unknown>)[key];
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });
}

/**
 * A media item as a frame draws it, at the same URL the app's card requests (`thumbUrl`, a video's poster, a GIF's original), so the
 * card's own image is already in the cache when it mounts; none for an item with no picture.
 */
function frameMedia(
  item: NonNullable<NonNullable<HydratedPost['content']>['media']>[number],
): PrerenderPost['media'] {
  const url =
    item.type === 'video'
      ? item.posterUrl || item.thumbUrl
      : item.type === 'gif'
        ? item.url || item.thumbUrl
        : item.thumbUrl || item.url;
  if (!url) return [];
  return [
    {
      url,
      ...(item.alt?.trim() ? { alt: item.alt.trim() } : {}),
      ...(item.width && item.height ? { width: item.width, height: item.height } : {}),
      ...(item.type === 'video' ? { video: true } : {}),
    },
  ];
}

/** The first frame's data for a post, from the hydrated post the card is built from. */
export function prerenderPost(post: HydratedPost, originUrl?: string): PrerenderPost {
  // The post's own words and media only. A boost is never prerendered, so an
  // embedded post here is a quoted one: another author's, never drawn as this
  // author's.
  const text = toReaderText(post.content?.text?.trim() || '').trim();
  const media = post.content?.media ?? [];
  const engagement = post.engagement;
  const count = (value: number | null | undefined) =>
    typeof value === 'number' && value >= 0 ? value : undefined;
  return {
    author: prerenderAuthor(post.user),
    text,
    lang: post.content?.textLang || post.metadata?.language || undefined,
    media: media.flatMap(frameMedia),
    createdAt: post.metadata?.createdAt,
    ...(originUrl ? { originUrl } : {}),
    counts: {
      likes: count(engagement?.likes),
      reposts: count(engagement?.reposts),
      replies: count(engagement?.replies),
      quotes: count(engagement?.quotes),
      saves: count(engagement?.saves),
    },
  };
}

/** The web hosts that are this app (mention.org, mention.earth): a link to one opens here, as the app opens it. */
function ownPath(href: string): string | null {
  try {
    const url = new URL(href);
    const host = canonicalFederationHost(url.hostname);
    return config.web.hosts.some((own) => canonicalFederationHost(own) === host)
      ? `${url.pathname}${url.search}${url.hash}`
      : null;
  } catch {
    return null;
  }
}

/**
 * Reader text as HTML: escaped, with its links (full URLs, `www.` hosts and bare domains, Clarity's, shown as X shows
 * them) and hashtags as real anchors. The same scan as the app's renderer, so the frame and the app agree.
 */
export function richText(text: string): string {
  let html = '';
  let last = 0;
  for (const entity of scanTextEntities(text, {
    kinds: ['url', 'hashtag'],
    urlTerminator: 'html',
  })) {
    html += escapeHtml(text.slice(last, entity.start));
    if (entity.kind === 'hashtag') {
      const tag = entity.value.toLowerCase();
      html += `<a href="/hashtag/${encodeURIComponent(tag)}">${escapeHtml(entity.raw)}</a>`;
    } else {
      const { url, trailing } = trimUrlTrailingPunctuation(entity.value);
      const href = toOpenableUrl(url);
      const own = ownPath(href);
      html += own
        ? `<a href="${escapeHtml(own)}">${escapeHtml(displayUrl(url))}</a>`
        : // Someone else's link: followed by people, not vouched for by Mention.
          `<a href="${escapeHtml(href)}" rel="nofollow ugc noopener" target="_blank">${escapeHtml(displayUrl(url))}</a>`;
      html += escapeHtml(trailing);
    }
    last = entity.end;
  }
  html += escapeHtml(text.slice(last));
  // The app draws `**bold**` as bold; so does the frame, or its words reflow
  // at the handover.
  return html.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
}

const TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
});
const DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** The app's own form, `11:04 AM · Nov 21, 2026` (in UTC: the server knows no reader's zone). */
function postTime(iso: string): string {
  const date = new Date(iso);
  return `${TIME_FORMAT.format(date)} · ${DAY_FORMAT.format(date)}`;
}

export function countLabel(value: number | undefined, one: string, many: string): string {
  if (value === undefined) return '';
  return `<span><b>${value}</b> ${value === 1 ? one : many}</span>`;
}

function avatarHtml(src: string | undefined, size: number): string {
  return src
    ? `<img class="mp-avatar" src="${escapeHtml(src)}" width="${size}" height="${size}" alt="" decoding="async">`
    : `<span class="mp-avatar" style="width:${size}px;height:${size}px"></span>`;
}

/** The link to a remote post or profile on its own server. */
export function originLink(originUrl: string | undefined): string {
  if (!originUrl || !URL.canParse(originUrl)) return '';
  const { hostname } = new URL(originUrl);
  return ` · <a href="${escapeHtml(originUrl)}" rel="noopener" target="_blank">View on ${escapeHtml(hostname)}</a>`;
}

/** A list of posts under a heading, or nothing when there is none. */
export function renderPostList(posts: readonly PrerenderListPost[], heading: string): string {
  if (!posts.length) return '';
  const items = posts
    .map((post) => {
      const { author } = post;
      const name = author.profilePath
        ? `<a href="${escapeHtml(author.profilePath)}">${escapeHtml(author.name)}</a>`
        : escapeHtml(author.name);
      const time = post.createdAt
        ? `<time datetime="${escapeHtml(post.createdAt)}">${escapeHtml(postTime(post.createdAt))}</time>`
        : 'Post';
      const counts =
        countLabel(post.counts?.likes, 'like', 'likes') +
        countLabel(post.counts?.reposts, 'repost', 'reposts');
      return (
        `<article class="mp-item"${post.lang ? ` lang="${escapeHtml(post.lang)}"` : ''}>` +
        `<p class="mp-item-by"><b>${name}</b>${author.handle ? ` @${escapeHtml(author.handle)}` : ''} · <a href="${escapeHtml(post.path)}"${post.indexed === false ? ' rel="nofollow"' : ''}>${time}</a></p>` +
        (post.text ? `<p class="mp-item-text">${richText(post.text)}</p>` : '') +
        (counts ? `<p class="mp-item-counts">${counts}</p>` : '') +
        `</article>`
      );
    })
    .join('');
  return `<section class="mp-list"><h2 class="mp-heading">${escapeHtml(heading)}</h2>${items}</section>`;
}

/** The tallest a timeline row's picture is drawn (the app's row). */
const TIMELINE_MEDIA_HEIGHT = 420;

/** How long ago `iso` was, as the app's row says it: `now`, `5m`, `3h`, `4d`, else the day (`Dec 8`). */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return '';
  const minutes = Math.max(0, Math.floor((now - then) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d`;
  return new Date(then).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * A timeline as the app's Home draws it (`renderTimelineFrame`): a row per post, the avatar beside a column of the byline, the words and the
 * first picture in its own box (a video's poster at 16:9, a picture clamped between 4:5 and 2:1, as the app's card does), the action row's
 * space under it. The first picture is asked for first: it is the screen's largest paint.
 */
export function renderTimelineRows(posts: readonly PrerenderListPost[]): string {
  return posts
    .map((post, index) => {
      const { author } = post;
      const link = (inner: string) =>
        author.profilePath ? `<a href="${escapeHtml(author.profilePath)}">${inner}</a>` : inner;
      const time = post.createdAt
        ? `<time datetime="${escapeHtml(post.createdAt)}">${escapeHtml(relativeTime(post.createdAt))}</time>`
        : '';
      const media = post.media;
      // The app's box: the picture's own shape (a picture clamped between 4:5 and 2:1), as wide as the column allows and at most 420 px
      // tall, so a tall video is narrower, never cropped to a band.
      const own =
        media?.width && media.height ? media.width / media.height : media?.video ? 16 / 9 : 4 / 3;
      const ratio = media?.video ? own : Math.min(Math.max(own, 4 / 5), 2);
      const picture = media
        ? `<img class="mp-row-media" src="${escapeHtml(media.url)}" alt="${escapeHtml(media.alt ?? (media.video ? `Video by ${author.name}` : `Image by ${author.name}`))}"${index === 0 ? ' fetchpriority="high" loading="eager"' : ' loading="lazy"'} decoding="async" style="aspect-ratio:${ratio.toFixed(4)};width:min(calc(100% - 4px),${Math.round(TIMELINE_MEDIA_HEIGHT * ratio)}px)">`
        : '';
      return (
        (post.pinned ? `<p class="mp-row-pin">Pinned</p>` : '') +
        `<article class="mp-row${post.pinned ? ' mp-row-pinned' : ''}"${post.lang ? ` lang="${escapeHtml(post.lang)}"` : ''}>` +
        link(avatarHtml(author.avatar, 36)) +
        `<div class="mp-row-col"><p class="mp-row-by"><b>${link(escapeHtml(author.name))}</b>` +
        (author.handle ? ` <span>@${escapeHtml(author.handle)}</span>` : '') +
        (time ? ` · <a href="${escapeHtml(post.path)}">${time}</a>` : '') +
        `</p>` +
        (post.text ? `<p class="mp-row-text">${richText(post.text)}</p>` : '') +
        picture +
        `<div class="mp-actions" aria-hidden="true"></div></div></article>`
      );
    })
    .join('');
}

/** A list of in-site links under a heading, or nothing when there is none. */
export function renderLinkList(
  links: readonly { href: string; label: string }[],
  heading: string,
): string {
  if (!links.length) return '';
  const items = links
    .map((link) => `<li><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></li>`)
    .join('');
  return `<section><h2 class="mp-heading">${escapeHtml(heading)}</h2><ul class="mp-links">${items}</ul></section>`;
}

/** Links to hashtag pages. */
export function hashtagLinks(tags: readonly string[]): { href: string; label: string }[] {
  return tags.map((tag) => ({ href: `/hashtag/${encodeURIComponent(tag)}`, label: `#${tag}` }));
}

/**
 * A plain page's layer: its content in the app's centre column.
 *
 * `landing` is a page whose app screen draws no `<h1>` of its own (home, a
 * hashtag), so the app removes the layer as soon as its route has committed
 * instead of waiting for a heading (`frontend/lib/prerender.ts`).
 *
 * `language` names the page's own words when they are not English (Explore's, asked for with `?hl=`): the document's
 * `lang` stays its content's.
 */
export function renderPrerenderPage(
  content: string,
  options: { landing?: boolean; language?: PageLanguage } = {},
): string {
  return (
    `<div id="${PRERENDER_ELEMENT_ID}" data-mention-prerender${options.landing ? '="landing"' : ''}>` +
    `<main class="mp-main mp-page"${langAttribute(options.language ?? 'en')}>${content}</main></div>`
  );
}

/**
 * The app's Home as its first frame: the top toolbar's band, the feed's tab, then the timeline's rows (`renderTimelineRows`). Its style is
 * {@link TIMELINE_STYLE}.
 */
export function renderTimelineFrame(rows: string, tab: string): string {
  return (
    `<div id="${PRERENDER_ELEMENT_ID}" data-mention-prerender="timeline">` +
    `<header class="mp-bar mp-home-bar" aria-hidden="true"></header>` +
    `<nav class="mp-tabs mp-home-tabs" aria-label="Home"><span class="mp-tab-on">${escapeHtml(tab)}</span></nav>` +
    `<main class="mp-main mp-timeline">${rows}</main></div>`
  );
}

/**
 * The timeline as the app's Home draws it at a phone's width, measured on the live app at 395 px (2026-12-11): a 55 px toolbar, the
 * feed's tab (15/18 bold, a 3 px indicator, 38 px tall) over a hairline, then each row: a 12 px gutter, a 36 px avatar 12 px from its
 * column, the byline at 15/20, the words at 15/20 4 px under it, the picture 12 px under them, 4 px in from the column, at most 420 px
 * tall, the action row's 16 px 15 px under it and 16 px under that, rows between hairlines.
 */
export const TIMELINE_STYLE =
  `#${PRERENDER_ELEMENT_ID} .mp-home-bar{height:55px}` +
  `#${PRERENDER_ELEMENT_ID} .mp-home-tabs{display:flex;gap:24px;max-width:600px;margin:0 auto;padding:0 12px;box-sizing:border-box;border-bottom:1px solid var(--border,#ccc)}` +
  `#${PRERENDER_ELEMENT_ID} .mp-home-tabs .mp-tab-on{padding:10px 0;font-size:15px;line-height:18px;font-weight:700;color:var(--primary-text,#06c);box-shadow:inset 0 -3px var(--primary-text,#06c)}` +
  `#${PRERENDER_ELEMENT_ID} .mp-timeline{padding-left:0;padding-right:0}` +
  `#${PRERENDER_ELEMENT_ID} .mp-row{display:flex;gap:12px;padding:12px 12px 0;border-bottom:1px solid var(--border,#ccc)}` +
  `#${PRERENDER_ELEMENT_ID} .mp-row .mp-avatar{width:36px;height:36px}` +
  `#${PRERENDER_ELEMENT_ID} .mp-row-col{flex:1;min-width:0}` +
  `#${PRERENDER_ELEMENT_ID} .mp-row-by{margin:0;font-size:15px;line-height:20px;color:var(--muted-foreground,#666);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}` +
  `#${PRERENDER_ELEMENT_ID} .mp-row-by b{color:var(--foreground,#111)}` +
  `#${PRERENDER_ELEMENT_ID} .mp-row-text{margin:4px 0 0;font-size:15px;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere}` +
  `#${PRERENDER_ELEMENT_ID} .mp-row-media{display:block;max-width:calc(100% - 4px);max-height:420px;margin:12px 0 0 4px;object-fit:cover;border-radius:12px;background:var(--muted,#ddd)}` +
  `#${PRERENDER_ELEMENT_ID} .mp-row .mp-actions{height:16px;margin:15px 0 16px}`;

/** The post's first frame, with the replies under it. */
export function renderPrerenderPost(
  page: PrerenderPost,
  postPath: string,
  replies: readonly PrerenderListPost[] = [],
  language: PageLanguage = 'en',
): string {
  const { author } = page;
  const authorLink = (inner: string) =>
    author.profilePath ? `<a href="${escapeHtml(author.profilePath)}">${inner}</a>` : inner;
  const media = page.media
    .map((item, index) => {
      const ratio = item.width && item.height ? item.width / item.height : 4 / 3;
      // The app clamps a single image between 4:5 and 2:1; reserve that box.
      const boxed = Math.min(Math.max(ratio, 4 / 5), 2);
      const alt = item.alt ?? (item.video ? `Video by ${author.name}` : `Image by ${author.name}`);
      return `<img class="mp-media${page.media.length > 1 ? ' mp-media-multi' : ''}" src="${escapeHtml(item.url)}" alt="${escapeHtml(alt)}"${index === 0 ? ' fetchpriority="high" loading="eager"' : ' loading="lazy"'} decoding="async" style="aspect-ratio:${boxed.toFixed(4)}">`;
    })
    .join('');
  const time = page.createdAt
    ? `<time datetime="${escapeHtml(page.createdAt)}">${escapeHtml(postTime(page.createdAt))}</time>`
    : '';
  const counts = [
    countLabel(page.counts.likes, 'like', 'likes'),
    countLabel(page.counts.replies, 'reply', 'replies'),
    countLabel(page.counts.reposts, 'repost', 'reposts'),
    // Quotes are counted on read (an extra statement per page), so the card's
    // hydration leaves them out; the app adds them to this row.
    countLabel(page.counts.quotes, 'quote', 'quotes'),
    countLabel(page.counts.saves, 'save', 'saves'),
  ].join('');
  return (
    `<div id="${PRERENDER_ELEMENT_ID}" data-mention-prerender>` +
    `<header class="mp-bar"><a class="mp-back" href="/" aria-label="Mention">&#8592;</a><h2>Post</h2></header>` +
    `<main class="mp-main">${renderCrumbs(
      [
        { label: author.name, ...(author.profilePath ? { href: author.profilePath } : {}) },
        { label: pageLinkCopy(language).post },
      ],
      language,
    )}<article class="mp-post"${page.lang ? ` lang="${escapeHtml(page.lang)}"` : ''}>` +
    `<div class="mp-author">${authorLink(avatarHtml(author.avatar, 36))}<div class="mp-who">` +
    `<h1 class="mp-name">${authorLink(escapeHtml(author.name))}</h1>` +
    (author.handle ? `<div class="mp-handle">@${escapeHtml(author.handle)}</div>` : '') +
    `</div></div>` +
    (page.text ? `<p class="mp-text">${richText(page.text)}</p>` : '') +
    (media ? `<div class="mp-gallery">${media}</div>` : '') +
    // The app's like/reply/repost row: its space, so nothing below moves.
    `<div class="mp-actions" aria-hidden="true"></div>` +
    `<p class="mp-meta"><a href="${escapeHtml(postPath)}">${time || 'Post'}</a>${originLink(page.originUrl)}</p>` +
    (counts ? `<p class="mp-counts">${counts}</p>` : '') +
    `</article>${renderPostList(replies, 'Replies')}${renderSiteFooter(language)}</main></div>`
  );
}

/**
 * The layer's style: the app's mobile post screen, measured on the live app at
 * 412 px (2026-11-28) — a 60 px bar, a 12 px gutter, a 36 px avatar, the name at
 * 15/17 bold, the body at 17/22, the media box with a 12 px radius, the action
 * row, the time and counts rows between hairlines — painted in the document's
 * theme tokens. Inline (`style-src` allows it), so it costs no request.
 *
 * The background is the app's screen surface as it is SEEN (sampled from the
 * live app: a card-coloured surface over the page background, ~85/15 in both
 * the light and the dark palette), not `--background` alone.
 *
 * `font` is the app's Inter when the document preloads it (`fontFaceCss`), with
 * `font-display: optional`: a font that arrives late is not swapped in under a
 * reader's eyes (a swap would shift the layer's text).
 */
/**
 * The frame's face on a Bloom page (no `fontUrl`): the app's own (`--bloom-font-sans`: Inter, preloaded with the page, then its fallback
 * sized to Inter's metrics), so its words wrap where the app's do; the system's where the page names none.
 */
const SYSTEM_OR_APP_FACE =
  'var(--bloom-font-sans,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif)';

export function prerenderStyle(fontUrl?: string, extra = ''): string {
  const L = `#${PRERENDER_ELEMENT_ID}`;
  const face = fontUrl
    ? `@font-face{font-family:"Mention Prerender";src:url("${escapeHtml(fontUrl)}") format("woff2");font-weight:100 900;font-display:optional}`
    : '';
  return (
    `<style id="${PRERENDER_ELEMENT_ID}-style">${face}` +
    `${L}{position:fixed;inset:0;z-index:2147483000;overflow-y:auto;background:var(--card,#fff);background:color-mix(in srgb,var(--card) 85%,var(--background));color:var(--foreground,#111);font:15px/20px ${fontUrl ? '"Mention Prerender",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif' : SYSTEM_OR_APP_FACE};transition:opacity .16s ease-out;-webkit-text-size-adjust:100%}` +
    `${L}.mp-leaving{opacity:0;pointer-events:none}` +
    `${L} a{color:inherit;text-decoration:none}` +
    `${L} .mp-text a{color:var(--primary-text,#06c)}` +
    `${L} .mp-bar{display:flex;align-items:center;gap:14px;height:60px;padding:0 10px;max-width:600px;margin:0 auto;box-sizing:border-box}` +
    `${L} .mp-bar h2{margin:0;font-size:16px;line-height:22px;font-weight:500}` +
    `${L} .mp-back{display:flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:50%;background:var(--surface,#eee);font-size:20px}` +
    `${L} .mp-main{max-width:600px;margin:0 auto;padding:0 12px 48px;box-sizing:border-box}` +
    `${L} .mp-author{display:flex;align-items:flex-start;gap:12px;padding-top:12px;min-height:36px}` +
    `${L} .mp-avatar{display:block;border-radius:50%;object-fit:cover;background:var(--muted,#ddd);flex:none}` +
    `${L} .mp-name{margin:0;font-size:15px;line-height:17px;font-weight:700}` +
    `${L} .mp-handle{color:var(--muted-foreground,#666);font-size:15px;line-height:18.75px}` +
    `${L} .mp-text{margin:12px 0 0;font-size:17px;line-height:22px;white-space:pre-wrap;overflow-wrap:anywhere}` +
    `${L} .mp-gallery{display:flex;gap:4px;margin-top:12px}` +
    `${L} .mp-media{display:block;width:100%;min-width:0;flex:1;object-fit:cover;border-radius:12px;background:var(--muted,#ddd)}` +
    `${L} .mp-media-multi{aspect-ratio:1!important}` +
    `${L} .mp-actions{height:20px;margin:14px 0}` +
    `${L} .mp-meta,${L} .mp-counts{margin:0;padding:12px 0;border-top:1px solid var(--border,#ccc);color:var(--muted-foreground,#666);font-size:14px;line-height:16px}` +
    `${L} .mp-counts{display:flex;gap:16px;border-bottom:1px solid var(--border,#ccc)}` +
    `${L} .mp-counts b{color:var(--foreground,#111);font-weight:600}` +
    `${L} .mp-crumbs{padding-top:12px;color:var(--muted-foreground,#666);font-size:14px;line-height:18px}` +
    `${L} .mp-crumbs ol{display:flex;flex-wrap:wrap;gap:0 8px;margin:0;padding:0;list-style:none}` +
    `${L} .mp-crumbs li+li::before{content:"\\203A";margin-right:8px}` +
    `${L} .mp-crumbs a{color:var(--primary-text,#06c)}` +
    `${L} .mp-page{padding-top:16px}` +
    `${L} .mp-title{margin:0;font-size:24px;line-height:30px;font-weight:700}` +
    `${L} .mp-lead{margin:12px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}` +
    `${L} .mp-heading{margin:24px 0 4px;font-size:16px;line-height:22px;font-weight:700}` +
    `${L} .mp-links{margin:0;padding:0;list-style:none;display:flex;flex-wrap:wrap;gap:8px 16px}` +
    `${L} .mp-links a,${L} .mp-item-text a,${L} .mp-lead a{color:var(--primary-text,#06c)}` +
    `${L} .mp-footer{margin-top:24px;padding-top:16px;border-top:1px solid var(--border,#ccc)}` +
    `${L} .mp-item{padding:12px 0;border-top:1px solid var(--border,#ccc)}` +
    `${L} .mp-item-by{margin:0;color:var(--muted-foreground,#666);font-size:14px;line-height:18px}` +
    `${L} .mp-item-by b{color:var(--foreground,#111)}` +
    `${L} .mp-item-text{margin:4px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}` +
    `${L} .mp-item-counts{display:flex;gap:16px;margin:8px 0 0;color:var(--muted-foreground,#666);font-size:14px;line-height:16px}` +
    // Wide screens: the app's centre column sits ~49 px left of the page's
    // centre (its navigation rail is wider than its trends rail), measured at
    // 1440 px. The rails themselves appear with the app.
    `@media (min-width:1280px){${L} .mp-bar,${L} .mp-main{max-width:620px;margin-left:calc(50% - 359px)}${L} .mp-bar{height:68px}}` +
    extra +
    `</style>`
  );
}

/** The Inter file the document preloads for its first paint (`web-font-preload.mjs`), if any. */
export function firstPaintFontUrl(shell: string): string | undefined {
  const match = /<link\b[^>]*\bhref="(\/[^"]+\.woff2)"[^>]*\bdata-first-paint-font\b/.exec(shell);
  return match?.[1];
}

/**
 * Whether this shell's release removes the layer (`frontend/public/index.html`
 * carries the marker). The frontend and the backend deploy separately; a layer
 * over a release that cannot remove it would cover the app for good.
 */
export function shellRemovesFirstFrame(shell: string): boolean {
  return /<meta name="mention-first-frame" content="1"/.test(shell);
}

/**
 * The first frame is for crawlers and readers without JavaScript only: a browser
 * that runs scripts never paints it (the app boots on top), signed in or not, so
 * a signed-in reader never sees a public document in place of their own view.
 * Styles only: no inline script, so a strict Content Security Policy (Bloom's
 * edge Worker, `web.security`) needs no hash of the origin's. The noscript
 * fallback keeps it visible for non-JS readers (crawlers that parse the static
 * HTML).
 */
const SEO_PRERENDER_HIDE_STYLE =
  `<style id="seo-prerender-hide">#${PRERENDER_ELEMENT_ID}{display:none!important}</style>` +
  `<noscript><style>#${PRERENDER_ELEMENT_ID}{display:block!important}</style></noscript>`;

/** The rules that hide the frame from a browser that runs scripts. */
export function prerenderHideHtml(): string {
  return SEO_PRERENDER_HIDE_STYLE;
}

/** Insert the layer as the body's first child, ahead of `#root`. */
export function injectPrerender(html: string, layer: string): string {
  if (!layer) return html;
  const body = /<body\b[^>]*>/i;
  return body.test(html) ? html.replace(body, (tag) => `${tag}${layer}`) : html;
}

/** The shell's `<noscript>` says the page itself, instead of asking for JavaScript. */
export function replaceNoscript(html: string, content: string): string {
  const block = `<noscript>${content}</noscript>`;
  const noscript = /<noscript\b[^>]*>[\s\S]*?<\/noscript>/i;
  return noscript.test(html) ? html.replace(noscript, () => block) : injectPrerender(html, block);
}

/** The post's path on Mention, as the layer links it. */
export function postPath(id: string): string {
  return `/p/${encodeURIComponent(id)}`;
}

/**
 * The app's boot downloads after the frame's own image: `fetchpriority="low"`
 * on the startup scripts, the route-layout preloads and the font preload. Used
 * for a profile, whose frame paints a ~65 KB cover that otherwise shares a slow
 * connection with the 1.5 MB app bundle (measured LCP 2.67–3.0 s → 2.36–2.64 s,
 * Slow 4G applied). The reader is already looking at the page; the app still
 * boots as soon as its bytes arrive.
 */
export function deprioritizeAppBoot(html: string): string {
  return html
    .replace(
      /<script\b(?![^>]*\bfetchpriority=)([^>]*\bsrc="\/_expo\/static\/js\/[^"]+"[^>]*)>/g,
      '<script fetchpriority="low"$1>',
    )
    .replace(
      /<link\b(?![^>]*\bfetchpriority=)([^>]*\b(?:data-route-layout|data-first-paint-font)\b[^>]*)>/g,
      '<link fetchpriority="low"$1>',
    );
}
