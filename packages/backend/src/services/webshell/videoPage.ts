/**
 * A post's video as the web shows it outside the app: the watch page
 * (`/watch/<id>`), the clips page (`/clips/<id>`), the embeddable player
 * (`/embed/<id>`) and its oEmbed document (`/oembed`).
 *
 * PURE, like `webShellRenderer.ts`: the route reads and hydrates the post and
 * decides whether it may be shown; this maps what it read.
 *
 * A post's video has ONE canonical page, where a tap opens it
 * ({@link canonicalVideoKind}): `/watch/<id>` for a post with a video that is
 * not tall, `/clips/<id>` for a post whose videos are all tall. The other page
 * names it as its canonical, so a search engine consolidates the two onto one.
 */
import { getNormalizedUserHandle } from '@oxy.so/core';
import {
  type HydratedPost,
  type HydratedPostSummary,
  isClipsVideo,
  type MediaItem,
  type PromotionBalance,
} from '@mention/shared-types';
import { toReaderText } from '@mention/shared-types/textEntities';
import { config } from '../../config';
import { shareImageOg } from './shareImage';
import {
  type OgData,
  canonicalProfilePath,
  cutAtWord,
  escapeHtml,
  interactionCounter,
} from './webShellRenderer';

export type VideoPageKind = 'watch' | 'clips';

/** What the pages of a post's video say about it: read from the hydrated post, cached by the route. */
export interface VideoFacts {
  postId: string;
  /** The video's name: the opening of the post's words, else who posted it. */
  title: string;
  /** The author's display name, else `@handle`. */
  author: string;
  /** The author's canonical profile URL, when they have a handle. */
  authorUrl?: string;
  /** The post's words as one line of reader text; absent when it has none. */
  text?: string;
  /** The video's alt text, when the author wrote one. */
  alt?: string;
  /** The playable file (the progressive original, which every browser and unfurler can play). */
  url: string;
  mime?: string;
  /** The still frame shown before playback. */
  poster: string;
  width?: number;
  height?: number;
  durationSec?: number;
  /** When the post was published, ISO 8601. */
  uploadDate?: string;
  views?: number | null;
  likes?: number | null;
  lang?: string;
  /**
   * The page that plays this video and is its canonical page
   * ({@link canonicalVideoKind}): `watch` for the post's first video that is not
   * tall, `clips` for its first tall one when it has no other. Absent for a boost,
   * whose video's page is its post's (`/p/<id>`): it repeats its original.
   */
  canonicalKind?: VideoPageKind;
}

/** Google reads a video title up to about this many characters. */
const TITLE_LENGTH = 70;
const DESCRIPTION_LENGTH = 200;
/** The player size an oEmbed or a card states when the video's own is unknown. */
const DEFAULT_SIZE = { width: 1280, height: 720 };

const brand = (): string => config.deployment?.branding.name ?? 'Mention';

/** A post's page path for its video. */
export function videoPagePath(kind: VideoPageKind, id: string): string {
  return `/${kind}/${encodeURIComponent(id)}`;
}

/** The embeddable player of a post's video. */
export function embedUrl(id: string): string {
  return `${config.web.origin}/embed/${encodeURIComponent(id)}`;
}

/**
 * The page a post's video is canonically found at, by where a tap opens it
 * (`isClipsVideo`, the app's `videoOpensInClips`): its watch page when it has a
 * video that is not tall (the one the watch page plays), else its reel when it
 * has a tall one; `undefined` when it has neither.
 */
export function canonicalVideoKind(media: readonly MediaItem[]): VideoPageKind | undefined {
  if (media.some(isWatchVideo)) return 'watch';
  if (media.some((item) => item.type === 'video' && isClipsVideo(item))) return 'clips';
  return undefined;
}

/** The width of the poster rendition (`MEDIA_VARIANT_VIDEO_POSTER`), which an oEmbed thumbnail is sized to. */
const POSTER_WIDTH = 1280;

/** The video's size, or a usual one (wide) when unknown. */
export function playerSize(facts: Pick<VideoFacts, 'width' | 'height'>): {
  width: number;
  height: number;
} {
  return facts.width && facts.height ? { width: facts.width, height: facts.height } : DEFAULT_SIZE;
}

/**
 * A video the watch page plays: one a tap opens in Watch, not in Clips (`isClipsVideo`, the app's `videoOpensInClips`).
 */
function isWatchVideo(item: MediaItem): boolean {
  return item.type === 'video' && !isClipsVideo(item);
}

function isPlayableVideo(item: MediaItem | undefined): item is MediaItem & { url: string } {
  return item?.type === 'video' && Boolean(item.url) && Boolean(item.posterUrl || item.thumbUrl);
}

/**
 * The video facts of a hydrated post: the video its watch page plays (its first
 * one that is not tall), else its first playable video with a still frame. A boost's body is
 * empty, so a boost carries its original's video, by its original's author. Null
 * for a post with no such video.
 */
export function videoFactsOf(post: HydratedPost, id: string): VideoFacts | null {
  const source: HydratedPostSummary =
    !post.content?.media?.length && post.originalPost ? post.originalPost : post;
  const media = source.content?.media ?? source.attachments?.media ?? [];
  const wide = media.find(isWatchVideo);
  const tall = media.find((item) => item.type === 'video' && isClipsVideo(item));
  // A boost repeats its original: its video's page is its post's.
  const canonicalKind: VideoPageKind | undefined =
    source !== post
      ? undefined
      : isPlayableVideo(wide)
        ? 'watch'
        : isPlayableVideo(tall)
          ? 'clips'
          : undefined;
  const video =
    canonicalKind === 'watch'
      ? wide
      : canonicalKind === 'clips'
        ? tall
        : media.find(isPlayableVideo);
  if (!isPlayableVideo(video)) return null;

  const user = source.user;
  const handle = getNormalizedUserHandle(user);
  const author = user?.name?.displayName?.trim() || (handle ? `@${handle}` : 'Someone');
  const text =
    toReaderText(source.content?.text ?? '')
      .replace(/\s+/g, ' ')
      .trim() || undefined;
  const engagement = source.engagement;
  return {
    postId: id,
    title: text ? cutAtWord(text, TITLE_LENGTH) : `Video by ${author}`,
    author,
    ...(handle
      ? {
          authorUrl: `${config.web.origin}${canonicalProfilePath({ username: handle })}`,
        }
      : {}),
    ...(text ? { text } : {}),
    ...(video.alt?.trim() ? { alt: video.alt.trim() } : {}),
    url: video.url,
    ...(video.mime?.startsWith('video/') ? { mime: video.mime } : {}),
    poster: (video.posterUrl || video.thumbUrl) as string,
    ...(video.width && video.height ? { width: video.width, height: video.height } : {}),
    ...(typeof video.durationSec === 'number' && video.durationSec > 0
      ? { durationSec: video.durationSec }
      : {}),
    ...(source.metadata?.createdAt ? { uploadDate: source.metadata.createdAt } : {}),
    ...(engagement ? { views: engagement.views, likes: engagement.likes } : {}),
    ...(source.content?.textLang ? { lang: source.content.textLang } : {}),
    ...(canonicalKind ? { canonicalKind } : {}),
  };
}

/** Where a post's video is watched on Mention: its canonical video page, else its post's page. */
export function videoHomeUrl(facts: Pick<VideoFacts, 'postId' | 'canonicalKind'>): string {
  return facts.canonicalKind
    ? `${config.web.origin}${videoPagePath(facts.canonicalKind, facts.postId)}`
    : `${config.web.origin}/p/${encodeURIComponent(facts.postId)}`;
}

/** A whole-second duration as ISO 8601 (`PT1M5S`). */
export function isoDuration(seconds: number): string {
  const total = Math.max(1, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${s || (!h && !m) ? `${s}S` : ''}`;
}

/** The oEmbed URL that describes one of a post's video pages. */
export function oembedHref(pageUrl: string): string {
  return `${config.web.origin}/oembed?url=${encodeURIComponent(pageUrl)}&format=json`;
}

/**
 * The head of a post's video page.
 *
 * Indexed, it names the video's canonical page (`/watch/<id>` or `/clips/<id>`);
 * not indexed, it is `noindex` and names no canonical — never both `noindex`
 * and a canonical elsewhere, two signals that disagree.
 */
export function mapVideoPageOg(
  facts: VideoFacts,
  kind: VideoPageKind,
  options: { indexed: boolean },
): OgData {
  // A video with no page of its own (a boost's) is no page of it to index.
  const indexed = options.indexed && facts.canonicalKind !== undefined;
  const canonical = `${config.web.origin}${videoPagePath(facts.canonicalKind ?? kind, facts.postId)}`;
  const own = `${config.web.origin}${videoPagePath(kind, facts.postId)}`;
  const url = indexed ? canonical : own;
  const title = `${facts.title} — ${facts.author} on ${brand()}`;
  const description = facts.text
    ? cutAtWord(facts.text, DESCRIPTION_LENGTH)
    : `A video by ${facts.author} on ${brand()}.`;
  const size = playerSize(facts);
  const embed = embedUrl(facts.postId);
  const interactionStatistic = [
    ...interactionCounter('WatchAction', facts.views),
    ...interactionCounter('LikeAction', facts.likes),
  ];
  return {
    title,
    description,
    // Indexed, the drawn share image of its canonical page (`<page>/share.jpg`); else the poster.
    ...(indexed ? shareImageOg(canonical) : { image: facts.poster }),
    ...(facts.alt ? { imageAlt: facts.alt } : {}),
    url,
    type: 'video.other',
    ...(facts.lang ? { lang: facts.lang } : {}),
    robots: indexed ? 'index,follow' : 'noindex,follow',
    ...(indexed ? {} : { omitCanonical: true }),
    video: {
      url: facts.url,
      ...(facts.mime ? { type: facts.mime } : {}),
      ...(facts.width && facts.height ? { width: facts.width, height: facts.height } : {}),
    },
    player: { url: embed, ...size },
    oembed: { href: oembedHref(url), title },
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'VideoObject',
      name: facts.title,
      // Required by Google's video results: the author's words, else what the clip is.
      description: facts.text || facts.alt || `A video by ${facts.author} on ${brand()}.`,
      thumbnailUrl: [facts.poster],
      ...(facts.uploadDate ? { uploadDate: facts.uploadDate } : {}),
      ...(facts.durationSec ? { duration: isoDuration(facts.durationSec) } : {}),
      contentUrl: facts.url,
      embedUrl: embed,
      url,
      ...(facts.lang ? { inLanguage: facts.lang } : {}),
      ...(facts.authorUrl
        ? { author: { '@type': 'Person', name: facts.author, url: facts.authorUrl } }
        : {}),
      ...(interactionStatistic.length ? { interactionStatistic } : {}),
    },
  };
}

/** The oEmbed `video` document of a post's video, sized within `max` when asked. */
export function videoOembed(
  facts: VideoFacts,
  max: { width?: number; height?: number } = {},
): Record<string, unknown> {
  const natural = playerSize(facts);
  const scale = Math.min(
    1,
    max.width && max.width > 0 ? max.width / natural.width : 1,
    max.height && max.height > 0 ? max.height / natural.height : 1,
  );
  const width = Math.max(1, Math.round(natural.width * scale));
  const height = Math.max(1, Math.round(natural.height * scale));
  const title = `${facts.title} — ${facts.author}`;
  // The poster is a rendition at most POSTER_WIDTH wide, in the video's shape.
  const thumb = Math.min(1, POSTER_WIDTH / natural.width);
  const html =
    `<iframe src="${escapeHtml(embedUrl(facts.postId))}" width="${width}" height="${height}" ` +
    `title="${escapeHtml(title)}" frameborder="0" ` +
    `allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowfullscreen></iframe>`;
  return {
    version: '1.0',
    type: 'video',
    provider_name: brand(),
    provider_url: `${config.web.origin}/`,
    title: facts.title,
    author_name: facts.author,
    ...(facts.authorUrl ? { author_url: facts.authorUrl } : {}),
    html,
    width,
    height,
    thumbnail_url: facts.poster,
    thumbnail_width: Math.round(natural.width * thumb),
    thumbnail_height: Math.round(natural.height * thumb),
    cache_age: 3600,
  };
}

/**
 * The paths whose post an oEmbed `url` may name: a video page, its player or
 * the post's page, on the web origin. Returns the post id, or null.
 */
export function oembedPostId(raw: string | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  // Any host of the web app, its aliases included (`config.web.hosts`), or its `www.` spelling.
  const onOrigin = config.web.hosts.some(
    (host) => url.hostname === host || url.hostname === `www.${host}`,
  );
  if (!onOrigin || !/^https?:$/.test(url.protocol)) return null;
  const match = /^\/(?:watch|clips|embed|p)\/([^/]+)\/?$/.exec(url.pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** The CSP of the player page: the only document Mention lets anyone frame. */
export const EMBED_CSP = [
  "default-src 'none'",
  'img-src https: data:',
  'media-src https: blob:',
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  'frame-ancestors *',
].join('; ');

const EMBED_STYLE =
  'html,body{margin:0;height:100%;background:#000;overflow:hidden}' +
  'video{display:block;width:100%;height:100%;object-fit:contain;background:#000}' +
  'a{position:absolute;right:10px;bottom:10px;padding:5px 10px;border-radius:999px;' +
  'background:rgba(0,0,0,.6);color:#fff;font:600 13px/1.2 system-ui,sans-serif;text-decoration:none}' +
  '.boost{right:auto;bottom:auto;left:10px;top:10px;display:flex;align-items:center;gap:5px}' +
  'p{margin:0;height:100%;display:flex;align-items:center;justify-content:center;gap:8px;' +
  'flex-direction:column;color:#fff;font:15px/1.4 system-ui,sans-serif;text-align:center;padding:0 16px}' +
  'p a{position:static}';

function embedDocument(title: string, body: string): string {
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex">' +
    `<title>${escapeHtml(title)}</title><style>${EMBED_STYLE}</style></head>` +
    `<body>${body}</body></html>`
  );
}

/** Remix Icon `rocket-2-line`, the app's Boost glyph (Bloom's `RiRocket2Line`). */
const ROCKET_PATH =
  'M15.5018 20.0048C14.8432 21.5841 13.5794 22.848 12 23.5066C10.4206 22.848 9.15679 21.5841 8.49816 20.0048H10.7575C11.0838 20.4934 11.5051 20.9171 12 21.248C12.4949 20.9171 12.9162 20.4934 13.2425 20.0048H15.5018ZM18 14.8095L20 17.0777V19.0048H4V17.0777L6 14.8095V9.00478C6 5.52153 8.50442 2.55822 12 1.45999C15.4956 2.55822 18 5.52153 18 9.00478V14.8095ZM17.2692 17.0048L16 15.5653V9.00478C16 6.68694 14.4292 4.57431 12 3.58384C9.57078 4.57431 8 6.68694 8 9.00478V15.5653L6.73076 17.0048H17.2692ZM12 11.0048C10.8954 11.0048 10 10.1093 10 9.00478C10 7.90021 10.8954 7.00478 12 7.00478C13.1046 7.00478 14 7.90021 14 9.00478C14 10.1093 13.1046 11.0048 12 11.0048Z';

/**
 * The money a boosted post has received, over its player: the app's Boost button as a
 * link to the post, where its menu says who paid. Money below a cent still reads
 * as money, as in the app (`BoostAction`).
 */
function boostAmountLink(postId: string, balance: PromotionBalance): string {
  const amount = new Intl.NumberFormat('en', {
    style: 'currency',
    currency: balance.currency,
  }).format(Math.max(balance.amount, 0.01));
  const href = `${config.web.origin}/p/${encodeURIComponent(postId)}`;
  return (
    `<a class="boost" href="${escapeHtml(href)}" target="_blank" rel="noopener" ` +
    `aria-label="Boost, ${escapeHtml(amount)} received">` +
    `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${ROCKET_PATH}"/></svg>` +
    `${escapeHtml(amount)}</a>`
  );
}

/**
 * The player page: the video with its still frame and a link to watch it on
 * Mention, the amount of the Boost funding the post, and nothing of the app. No
 * script runs in it.
 */
export function renderEmbedPage(facts: VideoFacts, boost?: PromotionBalance): string {
  const page = videoHomeUrl(facts);
  const label = facts.alt || facts.title;
  return embedDocument(
    `${facts.title} — ${facts.author} on ${brand()}`,
    `<video controls playsinline preload="metadata" poster="${escapeHtml(facts.poster)}" ` +
      `src="${escapeHtml(facts.url)}" aria-label="${escapeHtml(label)}"></video>` +
      `<a href="${escapeHtml(page)}" target="_blank" rel="noopener">Watch on ${escapeHtml(brand())}</a>` +
      (boost ? boostAmountLink(facts.postId, boost) : ''),
  );
}

/** The player page of a video that cannot be played here: a sentence and a link to Mention. */
export function renderEmbedUnavailable(id: string, message: string): string {
  const page = `${config.web.origin}/p/${encodeURIComponent(id)}`;
  return embedDocument(
    `${brand()}`,
    `<p>${escapeHtml(message)}<a href="${escapeHtml(page)}" target="_blank" rel="noopener">Open on ${escapeHtml(brand())}</a></p>`,
  );
}
