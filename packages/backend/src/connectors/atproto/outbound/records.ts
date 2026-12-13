import type { BlobRef, StrongRef } from '../pds/pdsClient';
import { type Facet, truncateGraphemes } from './richText';

/**
 * The `app.bsky.*` records Mention writes for its own accounts
 * (docs/bluesky-native.md#outbound), built from values already resolved. Pure:
 * every lookup (references, blobs, mentions) happens before, in `postWrite.ts`.
 */

export const POST_COLLECTION = 'app.bsky.feed.post';
export const LIKE_COLLECTION = 'app.bsky.feed.like';
export const REPOST_COLLECTION = 'app.bsky.feed.repost';
export const FOLLOW_COLLECTION = 'app.bsky.graph.follow';
export const PROFILE_COLLECTION = 'app.bsky.actor.profile';

/** The profile record's key, and its subject in `atproto_records`. */
export const PROFILE_RKEY = 'self';

/** Bluesky's limit on a display name, in graphemes. */
export const MAX_DISPLAY_NAME_GRAPHEMES = 64;

/** How many images an `app.bsky.embed.images` holds. */
export const MAX_EMBED_IMAGES = 4;

/** How many languages a post declares. */
const MAX_LANGS = 3;

/** Bluesky's limit on an image's alt text, in graphemes. */
const MAX_ALT_GRAPHEMES = 2_000;

/** An image uploaded for a post. */
export interface UploadedImage {
  blob: BlobRef;
  alt?: string;
  /** Pixel dimensions, when known. */
  width?: number;
  height?: number;
}

/** A link card (`app.bsky.embed.external`). */
export interface ExternalCard {
  uri: string;
  title: string;
  description: string;
  thumb?: BlobRef;
}

/** What a post embeds, before it is shaped into one of the embed types. */
export interface EmbedParts {
  /** The quoted post's record. */
  quote?: StrongRef;
  images: readonly UploadedImage[];
  card?: ExternalCard;
}

function imagesEmbed(images: readonly UploadedImage[]): Record<string, unknown> {
  return {
    $type: 'app.bsky.embed.images',
    images: images.slice(0, MAX_EMBED_IMAGES).map((image) => ({
      image: image.blob,
      alt: truncateGraphemes(image.alt?.trim() ?? '', MAX_ALT_GRAPHEMES),
      ...(image.width && image.height && image.width > 0 && image.height > 0
        ? { aspectRatio: { width: Math.round(image.width), height: Math.round(image.height) } }
        : {}),
    })),
  };
}

function externalEmbed(card: ExternalCard): Record<string, unknown> {
  return {
    $type: 'app.bsky.embed.external',
    external: {
      uri: card.uri,
      title: card.title,
      description: card.description,
      ...(card.thumb ? { thumb: card.thumb } : {}),
    },
  };
}

/**
 * The post's embed: a quote (`app.bsky.embed.record`, or `recordWithMedia` with
 * its images or card), else its images, else its link card. A card is only used
 * for a post with no images, as Bluesky's own composer does.
 */
export function buildEmbed(parts: EmbedParts): Record<string, unknown> | undefined {
  const media =
    parts.images.length > 0
      ? imagesEmbed(parts.images)
      : parts.card
        ? externalEmbed(parts.card)
        : undefined;
  if (parts.quote) {
    const record = { $type: 'app.bsky.embed.record', record: parts.quote };
    return media ? { $type: 'app.bsky.embed.recordWithMedia', record, media } : record;
  }
  return media;
}

/**
 * The self-label a post the author marked sensitive carries. Mention's flag is
 * one boolean (its compose toggle) with no kind, so it maps to the one Bluesky
 * value that claims no more than "media a reader may not want to see":
 * `graphic-media`, which Bluesky warns on and the inbound side reads back as
 * sensitive (`post.mapper.ts`, `ADULT_LABEL_VALUES`).
 */
export function selfLabels(sensitive: boolean): Record<string, unknown> | undefined {
  if (!sensitive) return undefined;
  return {
    $type: 'com.atproto.label.defs#selfLabels',
    values: [{ val: 'graphic-media' }],
  };
}

/** `reply` of a post record: the thread's root and the direct parent. */
export interface ReplyRefs {
  root: StrongRef;
  parent: StrongRef;
}

/** An `app.bsky.feed.post`. */
export function buildPostRecord(input: {
  text: string;
  facets: readonly Facet[];
  createdAt: Date;
  langs: readonly string[];
  reply?: ReplyRefs;
  embed?: Record<string, unknown>;
  sensitive: boolean;
}): Record<string, unknown> {
  const labels = selfLabels(input.sensitive);
  const langs = [...new Set(input.langs.filter(Boolean))].slice(0, MAX_LANGS);
  return {
    $type: POST_COLLECTION,
    text: input.text,
    ...(input.facets.length > 0 ? { facets: input.facets } : {}),
    ...(input.reply ? { reply: input.reply } : {}),
    ...(input.embed ? { embed: input.embed } : {}),
    ...(langs.length > 0 ? { langs } : {}),
    ...(labels ? { labels } : {}),
    createdAt: input.createdAt.toISOString(),
  };
}

/** An `app.bsky.actor.profile` (key `self`). */
export function buildProfileRecord(input: {
  displayName: string;
  description: string;
  avatar?: BlobRef;
  banner?: BlobRef;
  pinnedPost?: StrongRef;
  createdAt: Date;
}): Record<string, unknown> {
  const displayName = truncateGraphemes(input.displayName.trim(), MAX_DISPLAY_NAME_GRAPHEMES);
  return {
    $type: PROFILE_COLLECTION,
    ...(displayName ? { displayName } : {}),
    ...(input.description ? { description: input.description } : {}),
    ...(input.avatar ? { avatar: input.avatar } : {}),
    ...(input.banner ? { banner: input.banner } : {}),
    ...(input.pinnedPost ? { pinnedPost: input.pinnedPost } : {}),
    createdAt: input.createdAt.toISOString(),
  };
}

/** An `app.bsky.feed.like` or `app.bsky.feed.repost` of `subject`. */
export function buildSubjectRecord(
  collection: typeof LIKE_COLLECTION | typeof REPOST_COLLECTION,
  subject: StrongRef,
  createdAt: Date,
): Record<string, unknown> {
  return { $type: collection, subject, createdAt: createdAt.toISOString() };
}

/** An `app.bsky.graph.follow` of `did`. */
export function buildFollowRecord(did: string, createdAt: Date): Record<string, unknown> {
  return { $type: FOLLOW_COLLECTION, subject: did, createdAt: createdAt.toISOString() };
}
