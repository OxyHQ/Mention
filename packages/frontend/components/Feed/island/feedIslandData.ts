/**
 * The feed's rows as the `FeedIsland` Compose island takes them (Bloom ADR 0003, M1): each post
 * row flattened to what the island's `FeedRow` draws (`Sources/FeedIsland/FeedData.bloom`
 * declares the same shapes, decoded by their derived `Codable`). The URLs are the ones the React
 * Native row asks for (`feedImageSrc`, `feedVideoPoster`, the avatar's `w96`), so both draw the
 * same pictures from the same cache keys; the time is Mention's own clock's.
 */
import { BLOOM_FIXTURE_CAROUSEL } from '@/config';
import type { HydratedPost, HydratedPostSummary, MediaItem, PostUser } from '@mention/shared-types';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types';
import { oxyServices } from '@/lib/oxyServices';
import { formatTimeAgo } from '@/utils/dateUtils';
import {
  feedImageSrc,
  feedMediaSrc,
  feedVideoPoster,
  FALLBACK_MEDIA_ASPECT_RATIO,
} from '@/utils/feedImages';
import { readMediaAspectRatio } from '@/utils/mediaTypes';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { toOpenableUrl, trimUrlTrailingPunctuation } from '@mention/shared-types/textEntities';
import { scanLinkifyEntities } from '@/utils/linkifyPattern';
import { documentByline, postLinkCards, withoutCardLinks } from '@/utils/postLinkCards';
import { parsePostInlineMarkdown } from '@/utils/postInlineMarkdown';
import { truncateInlineMarkdown } from '@oxy.so/bloom/markdown/inline';
import type { MarkdownInline } from '@oxy.so/bloom/markdown';
import type { FeedRow } from '../feedRows';
import { isMediaConcealed, postContentWarning, type WarningReader } from '@/utils/postWarning';
import i18n from '@/lib/i18n';
import { trustLevelOf } from '@/utils/trustLevel';

/** A string in the reader's language; English when the catalogue has none. */
function says(key: string, english: string): string {
  return i18n.t(key, { defaultValue: english }) || english;
}

export interface FeedIslandAuthor {
  id: string;
  name: string;
  handle: string;
  avatar?: string;
  /** Oxy's reputation level, 0 to 4 (`TrustBadge`): none at 0. */
  trustLevel: number;
  /** A fediverse account (its mark after the handle). */
  isFederated: boolean;
  /** A local channel (its megaphone after the handle). */
  isChannel: boolean;
}

/**
 * A run of a post's body, as `LinkifiedText` draws it: plain (`kind` empty), an address opened
 * outside the app (`url`), or a route of the app (`route`: a mention, a tag, a cashtag).
 */
export interface FeedIslandRun {
  text: string;
  kind: '' | 'url' | 'route' | 'more';
  href: string;
  /** Inline markdown's style (`**`, `*`, `~~`): the outermost wins; a markdown link is underlined. */
  style: '' | 'bold' | 'italic' | 'strike';
  underline: boolean;
}

/** A link's preview card (Bloom's `LinkPreviewCard`, from the post's Clarity document). */
export interface FeedIslandLink {
  url: string;
  title: string;
  site: string;
  description?: string;
  image?: string;
  byline?: string;
}

export interface FeedIslandMedia {
  kind: 'image' | 'gif' | 'video';
  url: string;
  aspect: number;
  /** A video's stream: the adaptive one when the server has it, else the original. */
  video?: string;
  /** Behind the sensitive-media cover (`PostAttachmentMedia`'s), until the reader reveals it. */
  concealed?: boolean;
  /** The key it is revealed under (`readerStateStore`): the media's id. */
  key?: string;
  /** The cover's words (`SensitiveMediaCover`), sent with a covered item only. */
  coverTitle?: string;
  coverTap?: string;
}

/** `ContentWarning`'s words, sent with a warned post only. */
export interface FeedIslandWarningLabels {
  label: string;
  /** The card's eyebrow, `uppercase` as React Native draws it. */
  caps: string;
  show: string;
  hide: string;
}

export interface FeedIslandQuote {
  id: string;
  author: FeedIslandAuthor;
  text: string;
  time: string;
  media: FeedIslandMedia[];
}

export interface FeedIslandPost {
  id: string;
  author: FeedIslandAuthor;
  text: string;
  time: string;
  media: FeedIslandMedia[];
  quote?: FeedIslandQuote;
  /** The body as runs: its links, mentions and tags in the primary ink. */
  runs: FeedIslandRun[];
  link?: FeedIslandLink;
  isEdited: boolean;
  /** The row is a repost (the repost glyph after the time). */
  isBoost: boolean;
  /** The reposter's avatar when the row draws author and reposter as a cluster. */
  boosterAvatar?: string;
  repostedBy?: string;
  replies: number;
  reposts: number;
  likes: number;
  saves: number;
  isLiked: boolean;
  isReposted: boolean;
  isSaved: boolean;
  canReply: boolean;
  /** "Replying to @…": the parent's author, when the parent is not drawn above the row. */
  replyingTo?: string;
  /** The author's content warning (`ContentWarning`): while closed it stands for the body. */
  warning?: string;
  /** The reader opened the warning. */
  warningOpen?: boolean;
  warningLabels?: FeedIslandWarningLabels;
}

/** What the island sends back (`FeedIntent`). */
export interface FeedIslandIntent {
  kind: string;
  postId: string;
  index: number;
  href: string;
}

/** Mention's body cut (`PostContentText`'s default): the first 280 characters. */
const BODY_LIMIT = 280;

/** An avatar's URL at the row's variant (the composer's avatar too). */
export function feedIslandAvatar(avatar: string | null | undefined): string | undefined {
  return avatarUrl(avatar);
}

function avatarUrl(avatar: string | null | undefined): string | undefined {
  if (!avatar) return undefined;
  if (/^https?:\/\//i.test(avatar)) return avatar;
  try {
    return oxyServices.assets.renderUrl(avatar, MEDIA_VARIANT_AVATAR);
  } catch {
    return undefined;
  }
}

function displayName(user: PostUser | undefined): string {
  const name = user?.name as
    | { displayName?: string; full?: string; first?: string }
    | string
    | undefined;
  const text =
    typeof name === 'string' ? name : (name?.displayName ?? name?.full ?? name?.first ?? undefined);
  return text?.trim() || user?.username || '';
}

export function islandAuthor(user: PostUser | undefined): FeedIslandAuthor {
  return {
    id: user?.id ?? '',
    name: displayName(user),
    handle: user?.username ?? '',
    avatar: avatarUrl(user?.avatar),
    trustLevel: trustLevelOf(user) ?? 0,
    isFederated: Boolean(user?.isFederated),
    isChannel: (user as { kind?: string } | undefined)?.kind === 'channel' && !user?.isFederated,
  };
}

/** A plain run, linkified as `LinkifiedText` segments it: its links, mentions, tags and cashtags. */
function linkified(text: string, style: FeedIslandRun['style'], out: FeedIslandRun[]): void {
  const push = (t: string, kind: FeedIslandRun['kind'], href: string) => {
    if (t) out.push({ text: t, kind, href, style, underline: false });
  };
  let last = 0;
  for (const entity of scanLinkifyEntities(text)) {
    push(text.slice(last, entity.start), '', '');
    last = entity.end;
    if (entity.kind === 'url') {
      const { url, trailing } = trimUrlTrailingPunctuation(entity.value);
      push(url, 'url', toOpenableUrl(url));
      push(trailing, '', '');
    } else if (entity.kind === 'mentionDisplay') {
      const source = /^https?:\/\//i.test(entity.value);
      const handle = source ? undefined : getNormalizedUserHandle({ username: entity.value });
      const href = source
        ? `/mention?uri=${encodeURIComponent(entity.value)}`
        : handle
          ? `/@${handle}`
          : '';
      push(String(entity.label ?? entity.raw), href ? 'route' : '', href);
    } else if (entity.kind === 'federatedHandle') {
      push(entity.raw, 'route', `/@${entity.value}`);
    } else if (entity.kind === 'hashtag') {
      push(entity.raw, 'route', `/hashtag/${encodeURIComponent(entity.value)}`);
    } else if (entity.kind === 'cashtag') {
      push(entity.raw, 'route', `/search/${encodeURIComponent(`$${entity.value}`)}`);
    } else {
      push(entity.raw, '', '');
    }
  }
  push(text.slice(last), '', '');
}

/** Plain text linkified as `LinkifiedText` draws it (a profile's bio): addresses and mentions as links. */
export function islandLinkifiedRuns(text: string): FeedIslandRun[] {
  const out: FeedIslandRun[] = [];
  linkified(text, '', out);
  return out;
}

/**
 * The body's runs as `PostContentText` draws it: its inline markdown (strong, emphasis,
 * strikethrough, `[label](url)` links underlined), each plain run linkified, cut where the feed
 * cuts it (280 characters), and "Read more" after a cut body.
 */
function runs(source: string, whole = false): FeedIslandRun[] {
  const parsed = parsePostInlineMarkdown(source);
  const preview = whole
    ? { nodes: parsed.nodes, isTruncated: false }
    : truncateInlineMarkdown(parsed.nodes, BODY_LIMIT);
  const out: FeedIslandRun[] = [];
  const walk = (nodes: readonly MarkdownInline[], style: FeedIslandRun['style']) => {
    for (const node of nodes) {
      if (node.type === 'text' || node.type === 'code') {
        linkified(node.value, style, out);
      } else if (node.type === 'break') {
        out.push({ text: '\n', kind: '', href: '', style, underline: false });
      } else if (node.type === 'link') {
        const text = node.children.map((c) => ('value' in c ? c.value : '')).join('');
        out.push({ text, kind: 'url', href: toOpenableUrl(node.url), style, underline: true });
      } else {
        const own =
          node.type === 'strong' ? 'bold' : node.type === 'emphasis' ? 'italic' : 'strike';
        walk(node.children, style || own);
      }
    }
  };
  walk(preview.nodes, '');
  if (preview.isTruncated) {
    out.push({ text: ' Read more', kind: 'more', href: '', style: '', underline: false });
  }
  return out;
}

/** The post's first link card, when the row draws one (no media: `PostAttachmentsRow` alone). */
function linkCard(post: HydratedPostSummary): FeedIslandLink | undefined {
  const card = postLinkCards(post.content?.text, (post as { documents?: never }).documents)[0];
  if (!card) return undefined;
  const doc = card.document;
  let host = '';
  try {
    host = new URL(card.url).hostname.replace(/^www\./, '');
  } catch {}
  const site = (doc?.publisher ?? host).toUpperCase();
  const title =
    doc?.title ||
    host +
      (() => {
        try {
          const u = new URL(card.url);
          return u.pathname.replace(/\/$/, '');
        } catch {
          return '';
        }
      })();
  return {
    url: card.url,
    title,
    site: site === title.toUpperCase() ? '' : site,
    description: doc?.description ?? undefined,
    image: doc?.imageUrl ?? undefined,
    byline: documentByline(doc),
  };
}

/**
 * The post's media; with `covered`, each item behind the sensitive-media cover until the reader
 * revealed it, under its own key (`PostAttachmentMedia`: `mediaId ?? src`).
 */
function media(post: HydratedPostSummary, covered?: (key: string) => boolean): FeedIslandMedia[] {
  const items = (post.attachments?.media ?? post.content?.media ?? []) as MediaItem[];
  const out: FeedIslandMedia[] = [];
  for (const item of items) {
    const aspect = readMediaAspectRatio(item) || FALLBACK_MEDIA_ASPECT_RATIO;
    const id = (item as { id?: unknown }).id;
    const cover = (src: string) => {
      const key = id != null && id !== '' ? String(id) : src;
      return covered?.(key)
        ? {
            concealed: true,
            key,
            coverTitle: says('post.sensitiveContent', 'Sensitive content'),
            coverTap: says('post.sensitiveContentTap', 'Tap to reveal'),
          }
        : {};
    };
    if (item.type === 'video') {
      const poster = feedVideoPoster(item);
      // The adaptive stream first, as the row's player prefers it.
      const stream = (item as { hlsUrl?: string }).hlsUrl || feedMediaSrc(item, 'playable');
      if (poster)
        out.push({
          kind: 'video',
          url: poster,
          aspect,
          ...(stream ? { video: stream } : {}),
          ...cover(stream || poster),
        });
    } else {
      const url = feedImageSrc(item);
      if (url)
        out.push({ kind: item.type === 'gif' ? 'gif' : 'image', url, aspect, ...cover(url) });
    }
  }
  return out;
}

function body(post: HydratedPostSummary): string {
  const text = post.content?.text ?? '';
  return text.length > BODY_LIMIT ? `${text.slice(0, BODY_LIMIT).trimEnd()}…` : text;
}

/** The body without the links its card shows, cut as `PostContentText` cuts it, as runs. */
function bodyRuns(post: HydratedPostSummary, cards: boolean, whole = false): FeedIslandRun[] {
  const text = post.content?.text ?? '';
  return runs(
    cards
      ? withoutCardLinks(text, postLinkCards(text, (post as { documents?: never }).documents))
      : text,
    whole,
  );
}

/**
 * "Replying to @…" as PostItem's reply context row (`resolveReplyContextRow`): the parent's
 * author, unless the parent is drawn right above (`parentShownAbove`).
 */
function replyingTo(post: HydratedPostSummary, parentShownAbove: boolean): string | undefined {
  if (parentShownAbove) return undefined;
  const context = (post as { replyContext?: { parentAuthor?: PostUser } }).replyContext;
  if (!context) return undefined;
  const parent = context.parentAuthor;
  const handle = parent ? getNormalizedUserHandle(parent) : undefined;
  const label = handle || (parent ? displayName(parent) : '');
  return label ? `@${label}` : undefined;
}

/** How a post is drawn in an island: its reposter, its pair, and whether its body is whole. */
export interface IslandPostOptions {
  /** The reposter's name for "Reposted by". */
  reposter?: PostUser;
  /** The reposter drawn behind the author (PostItem's cluster). */
  pair?: PostUser;
  isBoost?: boolean;
  /** The parent is drawn right above: no "Replying to". */
  parentShownAbove?: boolean;
  /** The whole body, uncut (the focused post of Post detail). */
  whole?: boolean;
  /**
   * What the reader has opened on a post (`readerStateStore`): its content warning and the media
   * it revealed. None: every warning closed, every sensitive item covered.
   */
  reader?: (postId: string) => WarningReader | undefined;
}

/** One post as an island row draws it (`FeedPost`). */
export function islandPost(shown: HydratedPost, options: IslandPostOptions = {}): FeedIslandPost {
  const {
    reposter,
    pair,
    isBoost = false,
    parentShownAbove = false,
    whole = false,
    reader,
  } = options;
  // PostItem's gate: while the author's content warning is closed it stands for the body and every
  // block under the header (media, link, quote). Opened, it is the reader's consent: no per-item
  // cover asks again. A sensitive post with no written warning covers each media item instead, and
  // its link card loses its picture (#2250).
  const warning = postContentWarning(shown);
  const entry = reader?.(shown.id);
  const gated = warning.length > 0 && !entry?.contentWarningOpen;
  const sensitive = (shown.metadata as { isSensitive?: unknown } | undefined)?.isSensitive === true;
  const covered = sensitive && !warning ? (key: string) => !entry?.revealedMedia?.[key] : undefined;
  // PostAttachmentsRow's order: the media, then the link's card, one more cell of the carousel.
  const card = !shown.quotedPost && !gated ? linkCard(shown) : undefined;
  const link = card && covered ? { ...card, image: undefined } : card;
  const quoted = gated ? undefined : shown.quotedPost;
  // The quoted post's own media, covered while it is warned and not revealed; its warning stands
  // for its text. Pressed, the card opens the quoted post, where the reader decides.
  const quotedWarning = quoted ? postContentWarning(quoted) : '';
  const quotedEntry = quoted ? reader?.(quoted.id) : undefined;
  const quotedGated = quotedWarning.length > 0 && !quotedEntry?.contentWarningOpen;
  const engagement = shown.engagement;
  const viewer = shown.viewerState;
  const text = shown.content?.text ?? '';
  return {
    id: shown.id,
    author: islandAuthor(shown.user),
    text: gated ? '' : whole ? text : body(shown),
    runs: gated ? [] : bodyRuns(shown, link !== undefined, whole),
    link,
    isEdited: Boolean((shown.metadata as { isEdited?: boolean } | undefined)?.isEdited),
    isBoost,
    boosterAvatar: pair ? (avatarUrl(pair.avatar) ?? '') : undefined,
    time: time(shown),
    media: gated ? [] : media(shown, covered),
    quote: quoted
      ? {
          id: quoted.id,
          author: islandAuthor(quoted.user),
          text: quotedGated ? quotedWarning : body(quoted),
          time: time(quoted),
          media: media(quoted, (key) => isMediaConcealed(quoted, key, quotedEntry)),
        }
      : undefined,
    ...(warning
      ? {
          warning,
          warningOpen: !gated,
          warningLabels: {
            label: says('post.contentWarning', 'Content warning'),
            caps: says('post.contentWarning', 'Content warning').toLocaleUpperCase(),
            show: says('post.contentWarningShow', 'Show'),
            hide: says('post.contentWarningHide', 'Hide'),
          },
        }
      : {}),
    repostedBy: reposter ? displayName(reposter) : undefined,
    replies: engagement?.replies ?? 0,
    reposts: engagement?.reposts ?? 0,
    likes: engagement?.likes ?? 0,
    saves: engagement?.saves ?? 0,
    isLiked: Boolean(viewer?.isLiked),
    isReposted: Boolean(viewer?.isReposted),
    isSaved: Boolean(viewer?.isSaved),
    canReply: shown.permissions?.canReply !== false,
    replyingTo: replyingTo(shown, parentShownAbove),
  };
}

function time(post: HydratedPostSummary): string {
  const at = post.metadata?.createdAt;
  return at ? formatTimeAgo(at) : '';
}

/** The island's posts: the feed's post rows, a repost drawn as its original. */
export function feedIslandPosts(
  rows: readonly FeedRow[],
  reader?: IslandPostOptions['reader'],
): FeedIslandPost[] {
  const posts: FeedIslandPost[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.kind !== 'post' || !row.item?.id) continue;
    const item = row.item as HydratedPost;
    const boost = item.boost;
    const shown = (boost?.originalPost ?? item) as HydratedPost;
    if (seen.has(shown.id)) continue;
    seen.add(shown.id);
    const reposter = row.headReposter ?? (boost?.originalPost ? boost.actor : undefined);
    // PostItem's cluster: a pure boost of a one-author post draws the author and the booster
    // (not the thread head's reposter, nor a self-boost).
    const booster = !row.headReposter && boost?.originalPost ? boost.actor : undefined;
    const pair = booster && booster.id !== shown.user?.id ? booster : undefined;
    posts.push(
      islandPost(shown, {
        reposter,
        pair,
        isBoost: Boolean(boost?.originalPost),
        parentShownAbove: row.isThreadChild,
        reader,
      }),
    );
  }
  return CAROUSEL_FIXTURE ? withCarouselFixture(posts) : posts;
}

/**
 * A measurement build's fixture (`EXPO_PUBLIC_BLOOM_FIXTURE_CAROUSEL=1`): a post with media and a
 * link first, made of the feed's own first post with media and its first link card (or
 * `FIXTURE_LINK`), so the carousel's link cell is on screen whatever the feed holds. Never in a
 * release.
 */
const CAROUSEL_FIXTURE = BLOOM_FIXTURE_CAROUSEL;

/** The fixture's link when the feed holds none (a signed-out feed's posts often carry no link). */
const FIXTURE_LINK: FeedIslandLink = {
  url: 'https://mention.earth',
  title: 'Mention: what is happening, from the people it happens to',
  site: 'MENTION.EARTH',
};

function withCarouselFixture(posts: FeedIslandPost[]): FeedIslandPost[] {
  const withMedia = posts.find((p) => p.media.length > 0);
  if (!withMedia) return posts;
  const link = posts.find((p) => p.link !== undefined)?.link ?? FIXTURE_LINK;
  const fixture: FeedIslandPost = {
    ...withMedia,
    id: `fixture-carousel-${withMedia.id}`,
    media: withMedia.media.map((m) => ({ ...m, kind: 'image', video: undefined })),
    link,
    runs: [],
  };
  return [fixture, ...posts];
}

/** The post a row drew, by id, for an intent to act on. */
export function feedIslandPostById(rows: readonly FeedRow[], id: string): HydratedPost | undefined {
  for (const row of rows) {
    if (row.kind !== 'post') continue;
    const item = row.item as HydratedPost;
    const shown = (item.boost?.originalPost ?? item) as HydratedPost;
    if (shown.id === id) return shown;
    if (shown.quotedPost?.id === id) return shown.quotedPost as HydratedPost;
  }
  return undefined;
}
