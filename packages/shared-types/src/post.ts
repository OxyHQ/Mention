import type { CommerceReference } from './commerce';
import type { HomiioCaseReference } from './homiio';
import type { VibbrEventReference } from './vibbr';
/**
 * Post-related types for Mention social network
 */

import type { ImageVariantName } from '@oxy.so/utils/image';
import type { CommunityNoteSummary } from './communityNotes';
import type { AccountKind, AvatarCharacter, UserNameResponse } from '@oxy.so/contracts';
import type { Document as ClarityDocument } from '@clarity.surf/sdk' with {
  'resolution-mode': 'import',
};
export type { Document as ClarityDocument } from '@clarity.surf/sdk' with {
  'resolution-mode': 'import',
};
import type { GeoJSONPoint } from './common';
import type { LaneSummary } from './lane';
import type { PostJobContent, PostJobInput } from './postJob';

export enum PostType {
  TEXT = 'text',
  IMAGE = 'image',
  VIDEO = 'video',
  POLL = 'poll',
  REPOST = 'repost',
  QUOTE = 'quote',
  /**
   * A film of Mention Watch's catalog (`src/film.ts`): a platform title the official account
   * holds, always `visibility: catalog`. A film a person or a studio posts is a `video` post.
   */
  FILM = 'film',
}

/**
 * Every stored or wire value that means "a repost" while `'boost'` is being renamed to
 * `'repost'` (docs/repost-rename.md). Readers test against this list, never against one
 * value, so rows and payloads written under either name keep being understood; the old
 * value is removed from it in the last release of the rename.
 */
export const REPOST_TYPE_VALUES = ['boost', 'repost'] as const;

/** Whether a post, notification, interaction or slice-reason `type` means a repost. */
export function isRepostType(type: unknown): boolean {
  return type === 'boost' || type === 'repost';
}

export enum PostVisibility {
  PUBLIC = 'public',
  FOLLOWERS_ONLY = 'followers_only',
  /** Its owner, collaborators and the channel's operators only. */
  PRIVATE = 'private',
  /**
   * A private mention: its author and the people it is addressed to (its
   * recipients), nobody else. Never listed in any feed, profile, search or
   * collection; read through its thread and the private-mentions conversations.
   * Federates as an ActivityPub note addressed to its recipients only.
   */
  DIRECT = 'direct',
  /**
   * A title of Mention Watch's film catalog (`src/film.ts`): shown only by the catalog, at
   * its own page (`/watch/<slug>`), where its rights allow. Never listed in any feed,
   * profile, search or collection, never federated, and read through the post API by its
   * owner alone.
   */
  CATALOG = 'catalog',
}

/**
 * Oxy asset IMAGE variant names that the central asset service actually
 * generates (`packages/api/src/services/variantService.ts` `imageVariants`):
 * `w96` / `w128` / `thumb`(256) / `w320` / `w640` / `w1280` / `w2048` — all
 * named for their pixel width except the legacy `thumb` (also 256px,
 * predates the width-naming convention). `small`/`medium`/`large`/`original`/
 * `avatar` do NOT exist server-side and 404 on the CDN (`avatar` was `w128`'s
 * name for its first few hours before being renamed to match convention —
 * these are generic small-image sizes, not avatar-specific, so other
 * small-image contexts can reach for them too).
 *
 * These are the SINGLE source of truth for which variant each render context
 * requests, shared by the backend resolver (`utils/mediaResolver.ts`) and the
 * frontend (post media card / lightbox fallback) so the server-resolved and
 * client-fallback URL paths always agree.
 *
 * The in-feed post media card (~135–320px wide) and the profile media grid
 * (~190px cells) are both ≤320px, so the THUMB context maps to `w320` — large
 * enough for a retina render of those small surfaces, but far lighter than the
 * `w640`/`w1280`/`w2048` variants reserved for wider displays / the lightbox.
 *
 * Avatars render small and circular, so the AVATAR context maps to the
 * dedicated 96px square `w96` crop — most avatars across the app render
 * ≤40px (post headers ~36px, notifications, facepiles), so `w96` covers
 * those comfortably even at 3x DPR while staying lighter than the 128px
 * crop it replaced. A handful of surfaces render a MUCH bigger avatar —
 * the profile header (90px / 70px), the about page (80px), the OAuth consent
 * screens (72px / 56px), starter-pack and list avatar groups (56px) — where
 * `w96` would be visibly soft at 3x DPR; AVATAR_LG covers those with the 256px
 * `thumb` crop. Those call sites previously reached for VIDEO_POSTER purely
 * because it happened to equal `'thumb'`, which made every one of them read as
 * if it were rendering a video.
 *
 * VIDEO posters are two contexts, not one, and a single size cannot serve both:
 *  - VIDEO_THUMB (`w320`) is a small STILL — the profile media grid cell and
 *    the notification thumbnail. It matches THUMB exactly, so a video cell and
 *    an image cell in the same grid now cost the same.
 *  - VIDEO_POSTER (`w1280`) is the frame shown BEHIND a player, and both of its
 *    surfaces are full-width: the in-feed video card and the fullscreen Reels
 *    viewer. On a 3x-DPR phone that is ~1180 device px, so the two differ by
 *    padding, not by an order of magnitude. `w1280` covers both; `w2048` would
 *    add rows neither can show.
 * The previous single `'thumb'` (256px) was wrong at BOTH ends — it yielded
 * 144x256 for a 720x1280 source, too soft fullscreen, while the only other
 * working option (the raw `poster`, up to 1920px / ~240 KB) was ~6x oversized
 * for a grid cell.
 *
 * The profile banner is its own context: a full-bleed 170px-tall strip, so its
 * width — not the lightbox's — is what bounds it. The widest real surface is a
 * 3x-DPR phone (~430pt ⇒ ~1290 device px); the framed web panel is far narrower.
 * BANNER therefore maps to `w1280` rather than reusing FULL: at that height the
 * extra rows in `w2048` are invisible while costing ~1.5x the bytes, and the raw
 * no-variant original costs ~15x (measured on a live banner: 2.66 MB PNG
 * original / 270 KB `w2048` / 179 KB `w1280`).
 */
export const MEDIA_VARIANT_THUMB = 'w320' satisfies ImageVariantName;
export const MEDIA_VARIANT_FULL = 'w2048' satisfies ImageVariantName;
export const MEDIA_VARIANT_AVATAR = 'w96' satisfies ImageVariantName;
export const MEDIA_VARIANT_AVATAR_LG = 'thumb' satisfies ImageVariantName;
export const MEDIA_VARIANT_VIDEO_THUMB = 'w320' satisfies ImageVariantName;
export const MEDIA_VARIANT_VIDEO_POSTER = 'w1280' satisfies ImageVariantName;
export const MEDIA_VARIANT_BANNER = 'w1280' satisfies ImageVariantName;

export interface MediaItem {
  id: string;
  type: 'image' | 'video' | 'gif';
  /**
   * Accessibility description (alt text) for images, authored by the post creator
   * (Bluesky-style "ALT" feature). Optional passthrough — stored on the post and
   * returned in the DTO so the client can render the description and an "ALT"
   * badge. Not a URL; never resolved/rewritten.
   */
  alt?: string;
  /** Intrinsic pixel width when known (persisted at ingest from Oxy or AP). */
  width?: number;
  /** Intrinsic pixel height when known (persisted at ingest from Oxy or AP). */
  height?: number;
  /** Playback duration in seconds for video (and animated gif when detected). */
  durationSec?: number;
  /** Byte size when known (Oxy asset or federated cache). */
  sizeBytes?: number;
  /** Derived at ingest from width/height (Oxy canonical; AP pre-cache until Oxy wins). */
  orientation?: 'portrait' | 'landscape' | 'square';
  /** width / height, set at ingest together with orientation. */
  aspectRatio?: number;
  /** MIME type when known at ingest. */
  mime?: string;
  /**
   * Whether a video has an audio track, from Oxy's probe of the file
   * (`POST /assets/service/by-ids` reports `hasAudio`). Absent until Oxy
   * probed it. Stored bookkeeping like `mime`: never on the wire, read by
   * `isGifLikeMedia` (a video with no audio track is GIF-like).
   */
  hasAudio?: boolean;
  /**
   * When this video's adaptive HLS ladder finished transcoding, ISO-8601.
   *
   * ABSENT MEANS "NO ADAPTIVE STREAM", and the resolver treats it as such: it
   * emits `hlsUrl` only when this is set. That is the whole point of the field.
   * The manifest URL is derivable from the id (`?variant=hls_master`), so the
   * resolver used to emit it for every video — but Oxy transcodes
   * asynchronously and swallows per-rendition failures, so for many videos the
   * ladder is simply not there. The player learned that by failing: 403 on the
   * manifest, a playback error, and a fallback to the progressive original,
   * once per video per play. Measured on a Pixel 10 Pro.
   *
   * Filled from Oxy's own record of the transcode (`POST
   * /assets/service/by-ids` reports `hlsReadyAt`), never guessed here.
   */
  hlsReadyAt?: string;
  /** Original remote URL when federated media was cached to an Oxy file id. */
  remoteUrl?: string;
  /** True when this item's id was rewritten from a remote URL to an Oxy asset. */
  cachedFromFederation?: boolean;
  /**
   * Why Oxy no longer serves this item's file, when it does not: the file was
   * `deleted`, `blocked` (a rights or privacy takedown), moved to `trashed` by
   * its owner, or made `private` by its owner. Set by the backend from Oxy's
   * file events (ADR 0043 D9/D10); the row is kept so the item comes back when
   * the file does. Stored bookkeeping like `remoteUrl`: a withheld item is
   * dropped from every DTO and every federated copy, never rendered.
   */
  withheld?: 'deleted' | 'blocked' | 'trashed' | 'private';
  /**
   * Final, ready-to-render media URL resolved server-side (CDN or our media
   * proxy). Backends populate this so the frontend never computes URLs from `id`.
   */
  url?: string;
  /** Final, ready-to-render thumbnail URL (smaller variant) when available. */
  thumbUrl?: string;
  /**
   * Final, ready-to-render poster/still-frame URL for videos. For images this
   * mirrors `thumbUrl`.
   */
  posterUrl?: string;
  /**
   * Final, ready-to-render LARGE display URL for the fullscreen image viewer
   * (lightbox), when a large variant can be derived. Sized for the on-open
   * upgrade, not the raw original. Only present for native Oxy images;
   * federated/proxied media has no variant system, so this is omitted and the
   * viewer falls back to `url`.
   */
  fullUrl?: string;
  /**
   * Adaptive-bitrate HLS master playlist URL for native (non-federated) videos,
   * when the background transcode has produced one. `expo-video` (AVPlayer on
   * iOS, ExoPlayer on Android) plays an `.m3u8` URL natively and switches
   * quality automatically based on network conditions — no extra client code
   * needed beyond preferring this URL over `url`.
   *
   * NOT guaranteed to be ready: variant generation is fire-and-forget on
   * upload (see `OxyHQServices/packages/api/src/services/assetService.ts`
   * `queueVariantGeneration`), so a just-uploaded video's HLS ladder may not
   * exist yet — requesting it can 404/500. Consumers MUST fall back to `url`
   * (the raw original, always playable) on a playback error; never treat
   * `hlsUrl` as authoritative on its own. Omitted for federated/proxied video
   * (no Oxy variant system exists for those).
   */
  hlsUrl?: string;
  /**
   * True while a just-uploaded video's adaptive HLS ladder is still being made:
   * only for a native (Oxy-hosted) video with no `hlsReadyAt` whose post is
   * younger than the media-metadata enrich job's retry window
   * (`MEDIA_HLS_PROCESSING_WINDOW_MS` in the backend's `queue/constants.ts`),
   * the only time that job can still stamp `hlsReadyAt`. Never for a federated
   * video, even one mirrored to Oxy.
   *
   * Absent otherwise: a ready video carries `hlsUrl` instead, and an old video
   * that never got a ladder carries neither. Without this field a client could
   * not tell "processing" from "never", since both lack `hlsUrl`. Clients show
   * the video as processing and re-read the post (`GET /posts/:id`) until the
   * field is gone; the progressive `url` stays playable the whole time.
   */
  processing?: boolean;
  /**
   * True for a GIF-like video (`isGifLikeMedia` in `videoKind.ts`: shorter than
   * 10 s, tiny, near-silent bitrate, an animated image turned video, or no audio
   * track): the app plays it inline like a GIF (muted, looping) and its tap opens
   * neither Watch nor Clips. Set by `utils/mediaResolver.ts` on the wire, never
   * stored; absent for every other item.
   */
  gifLike?: boolean;
  /**
   * A native video's caption tracks, one WebVTT file per language, from Oxy
   * (`POST /assets/service/by-ids` reports them; the owner uploads them, or
   * speech-to-text writes them, `auto`).
   *
   * Two shapes on one field, like the ladder's `hlsReadyAt`/`hlsUrl` pair:
   * STORED with each track's `readyAt` (the revision of its URL), SERVED by
   * `utils/mediaResolver.ts` with a ready-to-render `url` built from that
   * revision, and never with `readyAt`. Absent when the video has none.
   */
  captions?: MediaCaption[];
  /**
   * The revision of the poster the video's owner chose on Oxy, ISO-8601: the
   * ready time of the poster and of every image size rendered from it, which
   * the resolver adds to `thumbUrl`/`posterUrl` so no cache keeps showing the
   * previous poster. Absent for the automatic poster. Stored bookkeeping like
   * `hlsReadyAt`: never on the wire.
   */
  posterRevision?: string;
}

/** One caption track of a video (see {@link MediaItem.captions}). */
export interface MediaCaption {
  /** Canonical BCP 47 tag (`es`, `pt-BR`). */
  lang: string;
  /** Human label: the language's own name unless the owner named it. */
  label: string;
  /** True when speech-to-text wrote it; false for a file the owner uploaded. */
  auto: boolean;
  /** Ready-to-render WebVTT URL. Present on the wire, never stored. */
  url?: string;
  /** When Oxy stored this version: the revision of `url`. Stored, never on the wire. */
  readyAt?: string;
}

export type PostAttachmentType =
  | 'media'
  | 'poll'
  | 'article'
  | 'location'
  | 'sources'
  | 'event'
  | 'room'
  | 'podcast'
  | 'homiioCase'
  | 'vibbrEvent'
  | 'job'
  | 'commerce';

export interface PostAttachmentDescriptor {
  type: PostAttachmentType;
  id?: string; // For media attachments and other id-referenced attachments
  mediaType?: 'image' | 'video' | 'gif';
}

export interface PostSourceLink {
  url: string;
  title?: string;
}

export interface PostArticleContent {
  articleId?: string;
  title?: string;
  body?: string;
  excerpt?: string;
}

export interface PostEventContent {
  capacity?: number | null;
  cancelled?: boolean;
  revision?: number;
  eventId?: string;
  name: string;
  date: string; // ISO date string
  location?: string;
  description?: string;
}

export interface PostRoomContent {
  roomId: string;
  title: string;
  status?: 'scheduled' | 'live' | 'ended';
  topic?: string;
  host?: string;
}

/** A Syra show reference. Facts belong to Syra and are resolved only while visible. */
export interface PostPodcastContent {
  syraPodcastId: string;
}

/** Presentational episode facts from current provider reads, never post storage. */
export interface PostPodcastEpisode {
  title: string;
  /** Video rendition of the episode, when the show publishes one. */
  videoUrl?: string;
  posterUrl?: string;
  width?: number;
  height?: number;
  durationSec?: number;
}

/** Input and storage both contain only the opaque Syra show reference. */
export type PostPodcastInput = PostPodcastContent;

/**
 * A Mention-authored job shared as an ordinary post — see {@link PostJobContent}
 * in `./job`. The share is an ordinary post: normal feed distribution/ranking
 * applies, the job card is a deep-link attachment, and paying for the listing
 * never boosts the post. Re-exported here (not just imported) so a consumer of
 * `PostContent` can reach the job attachment shape without a second import.
 */
export type { PostJobContent, PostJobInput } from './postJob';

/**
 * Where a localized rendition came from.
 *
 * The distinction is load-bearing, not decorative: only `author` variants
 * declare the post's languages (classification, ranking, federation) and only
 * they are signed onto the author's MTN chain. A machine translation is DERIVED
 * content — signing it into the author's record would attribute to them words
 * they never wrote.
 */
export type PostVariantSource = 'author' | 'machine';

/**
 * ONE localized rendition of a post.
 *
 * **A variant INHERITS everything it does not override.** That is the whole rule:
 *
 * - `media` absent → the variant shows `content.media` (the same images). It may
 *   still localize their descriptions through `alt`.
 * - `media` present → it REPLACES the media set outright (a different infographic
 *   per language). Each {@link MediaItem} already carries its own `alt`, so the
 *   `alt` map is meaningless here — the two are mutually exclusive, and supplying
 *   both is rejected at the boundary. Two sources of truth for one alt text is
 *   exactly the ambiguity this forbids.
 * - `article` absent → the variant shows `content.article`.
 *
 * `tag` is a canonical BCP-47 tag (`es-ES`); it is never a bare string from a
 * client — see `canonicalizeLanguageTag`.
 */
export interface PostContentVariant {
  /**
   * Canonical BCP-47 tag (`es-ES`).
   *
   * ABSENT when the post has no resolvable language — a body too short to detect
   * ("ok", "+1", a bare URL), or a federated Note that declares none. That is a
   * real state and the schema says so rather than inventing a tag: minting one
   * from a detector's best guess would stamp a wrong language on the post and
   * then federate that lie in `contentMap` / `language`. At most ONE variant may
   * be untagged, and it is the primary.
   */
  tag?: string;
  source: PostVariantSource;
  text: string;
  /** Localized alt text for the SHARED media set, keyed by media id. */
  alt?: Record<string, string>;
  /** Replaces the media set for this language entirely. */
  media?: MediaItem[];
  /** Localized long-form. `articleId` is NOT duplicated — it is the same entity. */
  article?: Pick<PostArticleContent, 'title' | 'body' | 'excerpt'>;
  createdAt?: string;
}

/**
 * A post's content AS STORED.
 *
 * The renditions are the only home for text: there is no top-level `text`
 * field, because every variant necessarily has its own body, so a body at the
 * top would necessarily be a copy of one of them. `media` and `article`, by
 * contrast, are genuinely SHARED — most posts have one media set that every
 * language uses — so they live once, at the top, and a variant overrides them
 * only when it actually differs. Pushing them into every variant would not
 * remove duplication; it would create it.
 *
 * **`variants[0]` is the primary.** It is the rendition that federates, that is
 * signed onto the chain, and that a reader falls back to. There is no separate
 * `primaryTag` field: that would just be a copy of `variants[0].tag`. Read it
 * through the resolver, never by indexing the array by hand.
 *
 * `poll`, `location` and `sources` are deliberately NOT per-variant: they are
 * facts about the post, not about a language (a poll especially — its votes must
 * aggregate; two polls would split the count).
 */
export interface StoredPostContent {
  commerce?: CommerceReference[];
  variants?: PostContentVariant[];
  /** See {@link PostContent.title}. */
  title?: string;
  /** See {@link PostContent.linkUrl}. */
  linkUrl?: string;
  media?: MediaItem[];
  article?: PostArticleContent;
  poll?: PollData;
  pollId?: string;
  location?: GeoJSONPoint;
  sources?: PostSourceLink[];
  event?: PostEventContent;
  room?: PostRoomContent;
  homiioCase?: HomiioCaseReference;
  vibbrEvent?: VibbrEventReference;
  podcast?: PostPodcastContent;
  job?: PostJobContent;
  attachments?: PostAttachmentDescriptor[];
}

/**
 * A post's content AS SERVED to a client — the RESOLVED view of
 * {@link StoredPostContent} for one particular reader.
 *
 * This is deliberately a different shape from what is stored. The server picks
 * the variant that fits the viewer and flattens it into `text` / `media` /
 * `article`, so every renderer keeps reading `content.text` and is simply
 * correct — the feed, the post detail, video captions, notification previews,
 * quote cards, share sheets, OG cards and MCP all get the right language without
 * knowing this feature exists. Resolving on the client instead would mean
 * teaching each of them the same lesson, and the one that forgot would silently
 * show the wrong language.
 *
 * A client also SENDS this shape when composing: `text` is then the primary
 * body, and the server turns it into the primary variant. That is an API
 * convenience, not storage — nothing keeps a second copy of the body on disk.
 */
export interface PostContent {
  /** The body, already resolved for this reader (or the primary body on write). */
  text?: string;
  /**
   * The renditions the reader can actually switch to: every AUTHOR variant, plus
   * the machine translation for their own language when one already exists.
   * `source` says which is which — there is no second list.
   *
   * Deliberately NOT a catalogue of every cached translation. Which languages
   * happen to sit in the machine cache is the SERVER's business: a client asks
   * "translate this to German" and the server decides whether that costs a
   * cache read or an inference call. Publishing the cache's contents would leak
   * an implementation detail into the API and invite clients to treat the cache
   * as the menu of what's possible — when in fact any language is.
   */
  variants?: PostContentVariant[];
  /**
   * The headline a post carries apart from its body: a federated `Page` or
   * `Article`'s (a Lemmy post's title), or a native post written in a community
   * (optional there, one plain-text line). It federates as the `Page`'s `name`.
   */
  title?: string;
  /**
   * The link a federated `Page` or `Article` is about (a Lemmy link post). Its
   * preview card arrives in `documents` like a link in the body; the title links
   * to it.
   */
  linkUrl?: string;
  /** Media, with this reader's localized alt text already merged in. */
  media?: MediaItem[];
  poll?: PollData; // Populated poll data for display
  pollId?: string; // Reference to poll document
  location?: GeoJSONPoint; // Location shared by user as part of post content
  sources?: PostSourceLink[]; // External sources cited within the post content
  article?: PostArticleContent; // Long-form, resolved for this reader
  event?: PostEventContent; // Optional event content
  room?: PostRoomContent; // Optional room content
  homiioCase?: HomiioCaseReference;
  vibbrEvent?: VibbrEventReference;
  podcast?: PostPodcastContent; // Optional Syra podcast show attached to the post
  job?: PostJobContent; // Optional Mention job listing attached to the post
  attachments?: PostAttachmentDescriptor[]; // Ordered attachments for rendering (media, poll, article, event, etc.)
  /**
   * The tag actually served in `text` — what the UI shows as "Showing in
   * Spanish". Absent when the post has no resolvable language.
   */
  textLang?: string;
  /**
   * `text` as plain text, served beside it (additive): each hydrated `[@Label](target)` mention is its label, the rest
   * as written. What a surface that draws no links shows (a widget, a notification, a third-party client).
   */
  plainText?: string;
  /** The entities in {@link plainText}, by their offsets in it: mentions, links, hashtags and cashtags. */
  facets?: PostTextFacet[];
  /** Stable Mercaria references, hydrated separately from social ranking. */
  commerce?: CommerceReference[];
}

/**
 * One entity of a post's {@link PostContent.plainText}: `start` and `end` are UTF-16 offsets into it (`end`
 * exclusive), so a client draws it without parsing the text.
 *
 *  - `mention`: an account, by its `handle` (`nate`, `alice@mastodon.social`), or by its profile page (`url`) when
 *    it is known only by that.
 *  - `link`: a full URL, a `www.` host or a bare domain (`mention.org`), found by Clarity's detector; `url` opens
 *    it (`https://` added when it had no scheme) and `display` is how it reads (no scheme, no `www.`, cut with `…`).
 *  - `hashtag` and `cashtag`: the `tag` without its `#` or `$`.
 */
export interface PostTextFacet {
  type: 'mention' | 'link' | 'hashtag' | 'cashtag';
  start: number;
  end: number;
  handle?: string;
  url?: string;
  display?: string;
  tag?: string;
}

/**
 * Content shape a CLIENT submits when creating a post. Identical to
 * {@link PostContent} except `podcast` and `job` carry only an id
 * ({@link PostPodcastInput}, {@link PostJobInput}); the server denormalizes the
 * full show/job metadata before persisting.
 */
export type PostContentInput = Omit<PostContent, 'podcast' | 'job'> & {
  podcast?: PostPodcastInput;
  job?: PostJobInput;
};

export interface PollData {
  question: string;
  options: string[];
  endTime: string;
  votes: Record<string, number>; // option index -> vote count
  userVotes: Record<string, string>; // current viewer id -> option index; empty for anonymous readers
}

export type ReplyPermission = 'anyone' | 'followers' | 'following' | 'mentioned' | 'nobody';

/**
 * Sentiment inferred from a post's content. `mixed` covers posts that are
 * simultaneously positive and negative (e.g. constructive criticism).
 */
export type PostSentiment = 'positive' | 'neutral' | 'negative' | 'mixed';

/**
 * High-level communicative intent inferred from a post's content. `other` is the
 * catch-all when no specific intent applies.
 */
export type PostIntent =
  | 'question'
  | 'announcement'
  | 'feedback'
  | 'opinion'
  | 'complaint'
  | 'joke'
  | 'news'
  | 'personal_update'
  | 'other';

/**
 * Quality / safety / ranking signals inferred from a post's content. Every score
 * is a normalized probability in the inclusive range 0..1.
 *
 * These are deliberately orthogonal so ranking can combine them without
 * re-parsing content — e.g. negative-but-constructive posts (high
 * `constructiveness`, low `toxicity`) stay eligible while toxic/ragebait posts
 * (high `toxicity`, low `constructiveness`) become downrank candidates.
 */
export interface PostClassificationScores {
  /** Likelihood the content is toxic, harassing, or abusive. */
  toxicity: number;
  /** Degree to which the content is constructive / adds value. */
  constructiveness: number;
  /** Likelihood the content is spam or low-effort promotion. */
  spam: number;
  /** Overall content quality (clarity, substance, effort). */
  quality: number;
  /** Degree to which the content is divisive / controversial. */
  controversy: number;
  /** Strength of negative emotional tone, independent of toxicity. */
  negativity: number;
}

/**
 * Status of a post's classification lifecycle. Classification is populated in two
 * stages that share this single object:
 * - `pending`: no classification at all (the column default): the deterministic
 *   baseline failed, or the post has nothing to classify (a repost).
 * - `baseline`: the cheap, deterministic Stage-A signals (language, region,
 *   normalized hashtags, rule-based topics, sensitive) have been filled at
 *   ingest. The async AI step has not enriched it yet.
 * - `classified`: the async AI Stage-B enrichment (sentiment, intent,
 *   quality/safety scores, refined topics) has completed; `classifiedAt` is set.
 * - `failed`: AI enrichment failed after the retry budget was exhausted.
 */
export type PostClassificationStatus = 'pending' | 'baseline' | 'classified' | 'failed';

/**
 * A single canonical topic on a post, resolved into the Topic registry. This is
 * the relational form of {@link PostClassification.topics}: it carries the same
 * topic `name` (slug) plus the registry `topicId` (when the name resolved to a
 * Topic document) and the discovered `relevance`/`type`. Personalization and
 * trending consume `topicId`; hidden-topic suppression and topic-page lookups
 * consume `name`.
 *
 * `topicId` is absent when the name could not be resolved to a Topic document
 * (e.g. the registry was unreachable at write time); readers that need an id
 * simply skip those entries and treat the topic as name-only.
 */
export interface ClassificationTopicRef {
  /** Lowercase topic slug — the same value stored in {@link PostClassification.topics}. */
  name: string;
  /** Topic-registry id when the name resolved to a Topic document; absent otherwise. */
  topicId?: string;
  /** Discovered relevance 1..10 (AI-extracted); absent for rule-based baseline topics. */
  relevance?: number;
  /** Whether this is an abstract topic or a named entity; absent for baseline topics. */
  type?: 'topic' | 'entity';
}

/**
 * Internal classification metadata for a post — the single content-intelligence
 * object used for ranking, search, recommendations, and moderation. It is
 * populated in two stages that coexist on this one object:
 *
 * - Stage A (deterministic, synchronous at ingest): cheap signals derived
 *   without any network/AI — {@link PostClassification.languages},
 *   {@link PostClassification.region}, {@link PostClassification.hashtagsNorm},
 *   {@link PostClassification.sensitive}, and rule-based {@link PostClassification.topics}.
 *   Runs on EVERY post (native and federated) on the same code path.
 *   {@link PostClassification.version} tracks the deterministic ruleset so posts
 *   can be re-baselined when rules change.
 * - Stage B (AI-inferred, async batch): {@link PostClassification.sentiment},
 *   {@link PostClassification.intent}, {@link PostClassification.scores},
 *   {@link PostClassification.confidence}, and refined topics that merge into the
 *   same {@link PostClassification.topics} list.
 *
 * It is intentionally SEPARATE from user-written {@link Post.hashtags}: hashtags
 * are explicit user tokens; `topics` here are inferred/normalized. The AI
 * provider/model is an infrastructure concern and is deliberately NOT stored on
 * the post.
 */
export interface PostClassification {
  /**
   * Topics/tags (lowercase, normalized slugs). Distinct from hashtags. Seeded by
   * Stage-A rule-based classification and refined/merged by Stage-B AI. This is
   * the lightweight, multikey-indexable slug form used for candidate fetching;
   * {@link PostClassification.topicRefs} carries the same topics enriched with
   * registry linkage for ranking/trending.
   */
  topics: string[];
  /**
   * The canonical topics resolved into the Topic registry — the relational form
   * of {@link PostClassification.topics} (same names, plus `topicId` and
   * discovered `relevance`/`type`). This is the single source of truth for the
   * algorithms (personalization topic-match by `topicId`, hidden-topic
   * suppression by `name`, trending aggregation, topic-page lookups). Absent
   * until the Stage-B AI batch resolves them; readers fall back to the slug-only
   * {@link PostClassification.topics} then treat the post as topic-less.
   */
  topicRefs?: ClassificationTopicRef[];
  /**
   * Stage-A. ALL detected/declared ISO 639-1 languages on the post (e.g. a
   * bilingual ES+EN post, or a Mastodon `contentMap` declaring several), primary
   * (dominant/declared) language first, deduped. This is the SINGLE canonical
   * classification-language field — there is no separate single-value field;
   * consumers read the array (the top-level {@link Post.language} carries the
   * single primary for the ActivityPub protocol). Absent when no language could
   * be determined, and absent on posts that predate multi-language classification
   * until the version-gated backfill populates them (language-match then goes
   * neutral for those posts).
   */
  languages?: string[];
  /**
   * Stage-A. Best-effort coarse region/country code (e.g. `'DE'`) or zone.
   * Deliberately weak — derived from a federated instance domain/TLD or locale —
   * and absent (`undefined`) when unknown. Never inferred from post text.
   */
  region?: string;
  /**
   * Stage-A. Canonical hashtags for this post: lowercase, `#`-stripped, trimmed,
   * deduplicated, alias-mapped. Mirrors the same normalization used for
   * {@link Post.hashtags} so ranking/discovery read one canonical form.
   */
  hashtagsNorm?: string[];
  /**
   * Stage-A. Candidate TREND TERMS extracted from the post's own text: unigrams
   * and adjacent-word phrases, lowercased and stop-word-filtered, with any `#`
   * marker stripped so a hashtag and the bare word collapse to ONE term
   * (`#FIFA`, `#fifa` and `FIFA` are all `fifa`).
   *
   * This is what makes trend detection a property of what people WROTE rather
   * than of who happened to type a `#`. Trending unions this with
   * {@link PostClassification.hashtagsNorm} and {@link PostClassification.topics}
   * into a single term space, so a burst is measured the same way whichever form
   * it arrived in.
   *
   * Absent on posts that predate term extraction; the union above is what keeps
   * detection working (on hashtags and topic slugs alone) for those, and the
   * corpus self-heals as new posts land.
   */
  trendTerms?: string[];
  /** Stage-A. Whether the content is marked sensitive/NSFW (pass-through). */
  sensitive?: boolean;
  /**
   * Stage-A. Version of the deterministic classifier ruleset that produced the
   * baseline signals. Bumped when the rules/taxonomy change so posts can be
   * re-baselined. Absent on posts that only carry legacy AI fields.
   */
  version?: number;
  /** Stage-B (AI). Absent until the post reaches `classified`. */
  sentiment?: PostSentiment;
  /** Stage-B (AI). Absent until the post reaches `classified`. */
  intent?: PostIntent;
  /** Stage-B (AI). Absent until the post reaches `classified`. */
  scores?: PostClassificationScores;
  /** Stage-B (AI). Overall confidence in the AI classification, 0..1. Absent until `classified`. */
  confidence?: number;
  status: PostClassificationStatus;
  /** When the post was successfully AI-classified (Stage B). Absent until `classified`. */
  classifiedAt?: Date;
}

export type PostAuthorRole = 'owner' | 'collaborator';
export type PostAuthorStatus = 'accepted' | 'pending' | 'declined' | 'stopped';

/**
 * How a person comes to be NAMED in a post's byline.
 *
 * A superset of {@link PostAuthorRole} because one byline entry is not an
 * `authorship` entry at all: the human who wrote a post published by a `channel`
 * account is recorded on `Post.writtenByOxyUserId`, deliberately OUTSIDE
 * `authorship` — putting them in it would return the post to their own profile
 * and their followers' timelines, which is the whole thing a channel decouples.
 *
 * They still belong in the byline when the channel discloses them, so
 * {@link HydratedAuthor} carries this wider role rather than claiming they are a
 * `collaborator`. `authorship` keeps the narrower {@link PostAuthorRole}, so no
 * authorship code has a `writer` case to handle.
 */
export type PostBylineRole = PostAuthorRole | 'writer';

export interface PostAuthorshipEntry {
  oxyUserId: string;
  role: PostAuthorRole;
  status: PostAuthorStatus;
  invitedAt?: string;
  respondedAt?: string;
}

export const MAX_POST_COLLABORATORS = 5;

/** Maximum authored text length for each post rendition. */
export const MAX_POST_TEXT_LENGTH = 25_000;

/**
 * Whether a post is published, and if not, why not.
 *
 * The three author-driven states are the ones a composer produces. `restricted`
 * is the fourth and is NOT one a client can ask for: it is set only by
 * moderation enforcement acting on a published CrowdSource decision, and cleared
 * only by the restore path when a correction supersedes that decision.
 *
 * `incomplete` is the fifth, is likewise not a client-facing state, and means
 * one thing: THE POST IS A POINTER AND WE DO NOT HAVE WHAT IT POINTS AT.
 *
 * A federated note that declares a quote carries text written ABOUT the quoted
 * post — "Grifters all the way down" is not a post, it is half of one. Shown
 * without its subject it is noise, and the reader is given the remote server's
 * `RE: <url>` fallback rendering instead of the thing being discussed.
 *
 * This is not a new rule. `importAnnounce` has always refused to create a boost
 * whose original could not be resolved ("skipped boost whose object could not be
 * resolved"), so a repost never appears without its content. Quotes were the
 * inconsistent case; this is them joining it.
 *
 * The one deliberate difference from the boost path: a boost is DROPPED and is
 * therefore unrecoverable, while an `incomplete` post is STORED. Threads
 * delivers by push exactly once and exposes no traversable outbox, so a dropped
 * note can never be fetched again — whereas an incomplete one is promoted to
 * `published` the moment `backfillQuotedPosts` resolves its quote, which is what
 * makes withholding reversible where dropping is not.
 *
 * Both non-author states live on this axis rather than in a subdocument of their
 * own because every feed source and the post-hydration ACL already require
 * `status: 'published'`. Reusing the invariant means such a post leaves
 * discovery, ranking, search and every DTO the moment the field is written, with
 * no query left behind to forget — while the author's own `visibility` choice
 * survives intact for the restore.
 *
 * {@link CreatePostRequest} deliberately keeps the narrow three-state union.
 */
export type PostPublicationStatus =
  'draft' | 'published' | 'scheduled' | 'restricted' | 'incomplete';

/**
 * Query parameter (`=1`) by which a client reading the feed states that it shows
 * the money backing a post on its Boost button and offers the post's Boost info.
 * Paid ranking weight applies only then.
 */
export const BOOST_AMOUNT_PARAM = 'boostAmount';

export interface PaidPromotionPayer {
  oxyUserId: string;
  handle: string;
  displayName?: string;
}

/** Present on a post a Boost is funding right now. */
export interface PaidPromotion {
  adId: string;
  /** Absent only when the account cannot be named right now. */
  payer?: PaidPromotionPayer;
  isDonation: boolean;
}

/**
 * What a post has received from Boosts, which its Boost button shows. It does not fall as the
 * money is spent. `promotionBalance` is the name installed apps read it by.
 */
export interface PromotionBalance {
  currency: string;
  amount: number;
}

export interface Post {
  paidPromotion?: PaidPromotion;
  promotionBalance?: PromotionBalance;
  id: string;
  _id?: string;
  oxyUserId: string; // Links to Oxy user (denormalized owner cache)
  /** Canonical multi-author list. Always includes exactly one owner with status accepted. */
  authorship?: PostAuthorshipEntry[];
  type: PostType;
  content: PostContent;
  visibility: PostVisibility;
  isEdited: boolean;
  editHistory?: string[];
  language?: string;
  mentions?: string[]; // oxyUserIds
  /**
   * Every hashtag detected for this post, in canonical form: lowercase, without
   * the leading `#`, deduplicated, first-seen order preserved. Populated by the
   * centralized backend normalizer immediately before persistence. Holds ALL
   * detected tags — including ones the normalizer removed from the visible
   * `content.text` when it cleaned a spammy block of 4+ consecutive hashtags.
   * This is the single source of truth for discovery, search, and trending.
   */
  hashtags?: string[];
  boostOf?: string; // original post id
  quoteOf?: string; // quoted post id
  parentPostId?: string; // for replies
  threadId?: string; // for thread posts
  replyPermission?: ReplyPermission[]; // Who can reply and quote this post
  reviewReplies?: boolean; // Whether to review and approve replies before they're visible
  quotesDisabled?: boolean; // Whether quote posts are disabled
  /**
   * The languages this post is targeted at, as base subtags (`es`, never
   * `es-ES`), plus `zxx` (no linguistic content) or `und` (everyone). Absent:
   * untargeted. A reader whose languages are known sees a targeted post in a feed
   * or search only when one of theirs is listed, or `zxx`/`und` is; its author,
   * a direct link and a reader whose languages are unknown always see it.
   */
  audienceLanguages?: string[];
  stats: PostStats;
  metadata: PostMetadata;
  location?: GeoJSONPoint; // Post creation location metadata
  status?: PostPublicationStatus;
  scheduledFor?: string;
  /**
   * Internal AI-inferred classification metadata (topics, sentiment, intent,
   * quality/safety scores). Separate from user {@link Post.hashtags}. Populated
   * asynchronously by the classification batch job; defaults to a `pending`
   * status on creation. The AI provider/model is never stored here.
   */
  postClassification?: PostClassification;
  createdAt: string;
  updatedAt: string;
}

export interface PostStats {
  likesCount: number;
  boostsCount: number;
  /**
   * Of the total {@link PostStats.boostsCount}, the subset that originated as
   * inbound ActivityPub Announces (federated boosts) rather than native reposts.
   * Maintained in lockstep with `boostsCount` at the federated import/undo sites,
   * so `boostsCount - federatedBoostsCount` yields the native boost count.
   * Defaults to 0; a version-gated backfill populates it for posts that predate
   * the field.
   */
  federatedBoostsCount: number;
  commentsCount: number;
  viewsCount: number;
  sharesCount: number;
  /** Number of authoritative Bookmark rows for this post. */
  savesCount: number;
}

export interface PostMetadata {
  isSensitive?: boolean;
  /**
   * Content-warning label from a federated source (ActivityPub `summary`, e.g.
   * Mastodon's content warning). Present only on federated posts that carry a CW;
   * the frontend renders it as a spoiler header gating the body.
   */
  spoilerText?: string;
  isPinned?: boolean;
  isBoosted?: boolean;
  isCommented?: boolean;
  isFollowingAuthor?: boolean;
  authorBlocked?: boolean;
  authorMuted?: boolean;
  hideEngagementCounts?: boolean;
  // Collaborative post federation lifecycle flags
  /** Set when a post with pending collab invites defers its fediverse delivery. Cleared once federation runs. */
  collabFederationDeferred?: boolean;
  /** Set after the post has been successfully delivered to the fediverse. Prevents a second delivery on invite resolution. */
  federationDelivered?: boolean;
}

/**
 * Subset of {@link PostMetadataState} that callers may set when creating a
 * post. Server-managed fields (timestamps, visibility, etc.) live elsewhere.
 */
export interface CreatePostMetadata {
  isSensitive?: boolean;
  hideEngagementCounts?: boolean;
  language?: string;
}

export interface CreatePostRequest {
  content: PostContentInput;
  visibility?: PostVisibility;
  /** Up to {@link MAX_POST_COLLABORATORS} local users to invite as co-authors. */
  collaboratorIds?: string[];
  parentPostId?: string;
  threadId?: string;
  /**
   * Source post for a quote. The frontend uses camelCase; the HTTP wire
   * format snake-cases this to `quoted_post_id` (see `feedService.createPost`).
   */
  quotedPostId?: string;
  mentions?: string[];
  hashtags?: string[];
  replyPermission?: ReplyPermission[];
  reviewReplies?: boolean;
  quotesDisabled?: boolean;
  status?: 'draft' | 'published' | 'scheduled';
  scheduledFor?: string;
  metadata?: CreatePostMetadata;
  /**
   * Target the post at readers of these languages (BCP-47 tags, stored as base
   * subtags; `zxx` for no linguistic content, `und` for everyone). Refused (400)
   * when empty, invalid, on a boost, or together with {@link filmSlug}.
   */
  audienceLanguages?: string[];
  /**
   * Target the post at the audience of a published Mention Watch film: its
   * spoken and dubbed languages, or `zxx` for a wordless film. Refused (400)
   * together with {@link audienceLanguages}; an unknown film is a 404.
   */
  filmSlug?: string;
  /**
   * The author's own lane for this post — an editorial decision about original
   * content, so the server refuses it on a reply or a boost (400). A quote takes
   * one: it is an original post with its own body and its own profile row.
   */
  laneId?: string;
  /**
   * Publish this post AS another Oxy account the caller operates. The post is
   * AUTHORED BY that account: it carries the account's `oxyUserId` and its
   * `authorship`, so it lands on that account's profile and in the timelines of
   * its followers, and it renders with its avatar and name because `user` IS that
   * account.
   *
   * The authenticated human is recorded OUTSIDE `authorship`, in
   * `writtenByOxyUserId`, and is disclosed only when the channel sets
   * `signPosts`. Putting them in `authorship` would both break that anonymity and
   * put the post back on their own profile.
   *
   * TWO FAMILIES OF ACCOUNT ARE ACCEPTED, on two different authorities:
   *
   *  - A **channel**, where accepted membership is the whole right. A channel can
   *    never be acted as (`isDelegatedActAsEligibleKind` refuses it — it is a content
   *    identity, not a seat), so this field, not a session switch, is the ONLY way
   *    a post comes to be authored by one. A channel post is additionally
   *    persisted `replyPermission: ['nobody']` — a channel takes no replies.
   *  - An **organization / project / bot**, where the right is `account:act_as` —
   *    the same permission that would let the caller switch INTO the account. The
   *    point of the field here is signing a post as the account WITHOUT switching;
   *    a member who may not be the account may not sign as it either. Such a post
   *    is an ordinary post in every other respect, replies included.
   *
   * A `personal` account is refused (400): authoring as a human login is
   * impersonation, and its owner posts as it by signing in.
   *
   * To put an account's post on your own profile you boost it; there is no field
   * for that, because a boost is already the right row with the right owner.
   */
  publishAsOxyUserId?: string;
  /**
   * Write this post IN a community (an Oxy account of kind `community`): the
   * post stays the caller's, carries the community as `community`, and appears on
   * the community's page and in its members' Following feeds. A community hosted
   * here relays it to its fediverse followers; a remote one (Lemmy, PieFed, Mbin)
   * is delivered it and announces it itself (FEP-1b12).
   *
   * Refused (400) on a reply (a reply takes its thread's community), a boost,
   * a post published as another account, a post that is not public, or an
   * account that is not a community; refused (403) when a moderator here banned
   * the caller from it. `content.title` is accepted only alongside it.
   */
  communityOxyUserId?: string;
}

export interface CreateThreadPostRequest {
  content: PostContentInput;
  visibility?: PostVisibility;
  mentions?: string[];
  hashtags?: string[];
  replyPermission?: ReplyPermission[];
  reviewReplies?: boolean;
  quotesDisabled?: boolean;
  metadata?: CreatePostMetadata;
  /**
   * Target the post at readers of these languages (BCP-47 tags, stored as base
   * subtags; `zxx` for no linguistic content, `und` for everyone). Refused (400)
   * when empty, invalid, on a boost, or together with {@link filmSlug}.
   */
  audienceLanguages?: string[];
  /**
   * Target the post at the audience of a published Mention Watch film: its
   * spoken and dubbed languages, or `zxx` for a wordless film. Refused (400)
   * together with {@link audienceLanguages}; an unknown film is a 404.
   */
  filmSlug?: string;
  /**
   * The lane for a thread post. A thread's continuations are REPLIES, which
   * carry no lane, so this is honored on the thread's ROOT only — the feed
   * renders the thread as one slice anchored on the root, which is where the
   * chip belongs anyway.
   */
  laneId?: string;
  /**
   * Publish THIS entry as another Oxy account the caller operates — the same
   * field, the same authorization and the same effects as
   * {@link CreatePostRequest.publishAsOxyUserId}, decided per entry.
   *
   * Accepted in BOTH modes, and it wins over
   * {@link CreateThreadRequest.publishAsOxyUserId} for the entry that carries it.
   * In `beast` mode the entries are independent posts, so this is the only way to
   * name an account. In `thread` mode entries carrying different accounts make the
   * thread a CONVERSATION between them — each such entry mechanically replies to
   * the one before it — which is coherent between organizations the caller
   * operates and is refused outright when a CHANNEL is one of them: a channel's
   * thread must use one account for every entry, because a post from a second
   * account would be a reply to the channel, and a channel takes none from anyone.
   *
   * Every refusal is raised for the WHOLE request before any entry is written,
   * like every other batch-level refusal here: half a batch cannot be undone in
   * one action.
   */
  publishAsOxyUserId?: string;
}

export interface CreateThreadRequest {
  mode: 'thread' | 'beast'; // thread = linked posts, beast = separate posts
  posts: CreateThreadPostRequest[];
  /**
   * ISO time to publish the whole batch at, instead of immediately. Accepted in
   * BOTH modes. One time covers every post, because the author picked a moment
   * for the set, not n moments.
   *
   * A THREAD is schedulable even though its continuations are replies to one
   * another: the ordering that makes that safe lives in the publish path, not in
   * a refusal here. `claimAndPublishScheduledPost` will not publish a post whose
   * parent has not published, and `ScheduledPostPublisher` walks each chain
   * parent-first and stops at its first failure — so a reply can never precede
   * the post it answers, under any interleaving or partial failure.
   */
  scheduledFor?: string;
  /**
   * Publish the WHOLE thread as an Oxy account the caller operates — one identity
   * for every entry, authorized once. Same field, same authorization and same
   * effects as {@link CreatePostRequest.publishAsOxyUserId}.
   *
   * **`thread` mode only** — a beast batch has no thread to speak for, so the
   * field is refused there (400) and each entry names its own account instead.
   *
   * It is the DEFAULT rather than the last word: an entry carrying its own
   * {@link CreateThreadPostRequest.publishAsOxyUserId} overrides it, which is what
   * makes a thread whose entries come from different accounts expressible. Naming
   * it here alone is the one-voice thread, and that is the ONLY shape a `channel`
   * may take.
   *
   * The continuations are stored as replies to their predecessor, which is how a
   * thread is joined at all — `PostCreationService` verifies each one against the
   * parent and the thread root before writing, and NOTHING here opens a channel's
   * posts to replies from anybody else: every entry is authored by the account, so
   * the reply gate refuses a third party on the continuations exactly as on the
   * root.
   */
  publishAsOxyUserId?: string;
  /**
   * Write the thread IN a community (hosted here or remote): the root carries
   * it, and every continuation, being a reply, takes its thread's community.
   * Thread mode only — a beast batch is refused (400). The root's
   * `content.title` is its optional title.
   */
  communityOxyUserId?: string;
}

export interface UpdatePostRequest {
  content?: PostContent;
  visibility?: PostVisibility;
  mentions?: string[];
  hashtags?: string[];
  /** Invite collaborators when editing a solo post within the 30-minute window. */
  collaboratorIds?: string[];
  /**
   * Move a still-SCHEDULED post to another time, ISO-8601. Accepted only while
   * the stored post is `scheduled`, and only for a time still ahead; earlier is
   * allowed. Omitted, the existing schedule stands.
   */
  scheduledFor?: string;
  /**
   * Move the post to another of the author's lanes, or out of every lane with
   * `null`. Served by `PATCH /posts/:id/lane`, which carries NO edit window —
   * see that handler for why.
   */
  laneId?: string | null;
  /**
   * Retarget the post ({@link CreatePostRequest.audienceLanguages}); `null` or
   * `[]` clears it, making the post untargeted again.
   */
  audienceLanguages?: string[] | null;
  /** Retarget the post at a published film's audience ({@link CreatePostRequest.filmSlug}). */
  filmSlug?: string;
}

export interface PostFeed {
  posts: Post[];
  hasMore: boolean;
  nextCursor?: string;
}

export interface PostFilters {
  authorId?: string;
  type?: PostType;
  visibility?: PostVisibility;
  hashtags?: string[];
  mentions?: string[];
  dateFrom?: string;
  dateTo?: string;
  isEdited?: boolean;
}

/**
 * Normalized API response structures for hydrated posts
 */

/**
 * Canonical embedded user identity on a post DTO — the SAME shape as the Oxy
 * `User` / `PublicUserProfile` (`@oxy.so/core` / `@oxy.so/contracts`). Oxy is the
 * single authority for user identity, so post hydration passes Oxy user fields
 * through UNCHANGED: there is NO Mention-local reshape (no flat `displayName`,
 * no pre-resolved `avatarUrl`, no wire `handle`).
 *
 * Renderers use ONE pattern (identical to Who-to-follow / the profile header):
 *  - name:   `name.displayName`, handle fallback via `getNormalizedUserHandle`
 *            / `displayNameOrHandle` — never show a blank name.
 *  - avatar: `<Avatar account={user} variant="thumb" />` through Bloom's
 *            shared character/image owner and `ImageResolver`. `avatar` is a bare Oxy file id; for a federated
 *            actor whose image was mirrored as a raw URL it may be an absolute
 *            `http(s)` URL, which Bloom renders directly.
 *  - handle: `getNormalizedUserHandle(user)` (reads `username` + `federation`/
 *            `instance`) — never a Mention-local `handle` field on the wire.
 *
 * A degraded/unresolvable author is represented with an EMPTY `username` and a
 * neutral `name.displayName: 'Unknown user'` (see `degradedActorSummary`), which
 * suppresses the `@handle` line and the profile link (the ghost-handle rule).
 */
export interface PostUser {
  id: string;
  username?: string;
  /** Canonical structured name; render `name.displayName` directly when present. */
  name: UserNameResponse;
  /** Bare Oxy file id (resolved by Bloom's ImageResolver) OR an absolute remote URL. */
  avatar?: string | null;
  verified?: boolean;
  /**
   * The account's Ethos percentage (0..100), derived by Oxy from Ethos
   * alone. 0 draws no badge, 1..100 draw Bloom's `TrustBadge`. Absent when Oxy did
   * not send a valid score; read it as "unknown", never as 0 or as bad standing.
   */
  trustScore?: number;
  /**
   * What the account IS — `personal`, `organization`, `project`, `bot`,
   * `channel`. Oxy's user DTO already carries it (verified live: a profile read
   * returns `kind: 'personal'`), and this interface is the canonical Oxy `User`
   * shape passed through unchanged, so omitting it was the anomaly.
   *
   * It earns its place rather than merely fitting: a post authored by a channel
   * account is an ORDINARY post whose author happens to be a channel, and the
   * row has to link to `/c/<handle>` instead of `/@<handle>`. Without this the
   * renderer cannot tell, and the only alternative is to send every author link
   * to `/@<handle>` and let the profile screen bounce — correct, but a wasted
   * navigation on every channel post.
   *
   * `AccountKind` comes from `@oxy.so/contracts`, which owns the account graph
   * and which this file already imports from — restating the union here would
   * be a second definition free to drift from the one the server validates
   * against.
   */
  kind?: AccountKind;
  /** Canonical stored 3D avatar; absent for accounts without one, including remote bots. */
  character?: AvatarCharacter;
  /**
   * The account's colour (Oxy's `User.color`, a Bloom preset key or a hex). A bot's
   * `character` carries no paint: Bloom draws it in this colour.
   */
  color?: string | null;
  isFederated?: boolean;
  federation?: { domain?: string; actorUri?: string; actorId?: string };
  instance?: string;
  /**
   * The account receives FairCoin tips: it linked its own Peable wallet and has tips switched on
   * (docs/tips.md). Mention's own fact, stamped when a post is hydrated (`services/tips`), never part of the
   * cached Oxy identity. Absent means no Tip action.
   */
  tipsEnabled?: boolean;
}

/** Bounded public identity carried beside legacy URL-only member facepiles. */
export type AvatarIdentitySummary = Pick<
  PostUser,
  | 'id'
  | 'username'
  | 'name'
  | 'avatar'
  | 'kind'
  | 'character'
  | 'color'
  | 'isFederated'
  | 'instance'
  | 'federation'
>;

export const FREE_POST_EDIT_MINUTES = 30;
export const PLUS_POST_EDIT_MINUTES = 24 * 60;

/** Capabilities of the currently authenticated viewer when enforcement is active. */
export interface MentionPlusFeatures {
  goldCheckEnabled?: boolean;
  accountId: string | null;
  enforced: boolean;
  hasPlus: boolean;
  canSchedule: boolean;
  editWindowMinutes: number;
}

/**
 * Owner-only source used to prefill the post editor.
 *
 * Unlike a hydrated post, `content.text` and every author variant retain raw
 * `[mention:<id>]` placeholders. `mentionUsers` carries canonical Oxy identity
 * for display when it resolves; an id can remain in `mentions` without a user
 * entry during an identity-service outage, preserving the stable reference
 * without inventing a handle.
 */
export interface PostEditSource {
  id: string;
  content: PostContent;
  mentions: string[];
  mentionUsers: PostUser[];
  authorship?: PostAuthorshipEntry[];
  parentPostId?: string;
  /**
   * The post's publication state. The composer needs it to know it is editing
   * something that has NOT gone out yet: a scheduled post is exempt from the
   * 30-minute edit window and can still be moved to another time, so the screen
   * must not tell the author about a deadline that does not apply to them.
   */
  status?: PostPublicationStatus;
  /** When a `scheduled` post is due to publish, ISO-8601. */
  scheduledFor?: string;
  /** Minutes from creation for a time-limited published post. Absent for drafts and channels. */
  editWindowMinutes?: number;
  /**
   * The account kind that PUBLISHED this post, for the same reason
   * {@link PostEditSource.status} is here: the composer must not promise a
   * deadline that does not apply. A `channel` post has no 30-minute window at
   * all — a publication corrects what it published — and a change to its body is
   * recorded in a public correction trail instead, which the screen has to say.
   *
   * Answered by the SERVER, out of the same identity read `updatePost` uses to
   * decide the rule, so the notice and the rule cannot disagree. Absent when the
   * author could not be resolved, which is exactly when the server applies the
   * window — so treating an absent value as "the window applies" is correct
   * rather than merely safe.
   */
  authorKind?: AccountKind;
}

export interface HydratedAuthor extends PostUser {
  role: PostBylineRole;
  status: PostAuthorStatus;
}

export interface PostViewerState {
  isOwner: boolean;
  isCollaborator: boolean;
  collabInvitePending?: boolean;
  viewerRole?: PostAuthorRole;
  isLiked: boolean;
  /**
   * @deprecated Always `false`: Mention has no downvote. Emitted only for the app versions shipped
   * before it was retired, which require the field.
   */
  isDownvoted?: boolean;
  isReposted: boolean;
  /** @deprecated Same value as `isReposted`, emitted for clients shipped before the rename. */
  isBoosted?: boolean;
  isSaved: boolean;
  /**
   * Whole seconds into the post's video where this reader stopped (`watch_history`), when they
   * watched part of it. Absent for a reader with no history of it and for a signed-out one.
   */
  resumePosition?: number;
  /** Which of the post's videos {@link resumePosition} is in, from 0. */
  resumeMediaIndex?: number;
}

export interface PostPermissions {
  canReply: boolean;
  canDelete: boolean;
  canPin: boolean;
  canViewSources: boolean;
  canEdit?: boolean;
  canStopSharing?: boolean;
  canViewInsights?: boolean;
}

export interface PostEngagementSummary {
  likes: number | null;
  reposts: number | null;
  /** @deprecated Same value as `reposts`, emitted for clients shipped before the rename. */
  boosts?: number | null;
  replies: number | null;
  saves?: number | null;
  /**
   * Posts that quote this one. Unlike the other counters this is NOT denormalized
   * onto `stats` — it is counted on read off the `quoteOf` index, so it is only
   * present when the caller asked for it (`includeQuoteCounts`, the post-detail
   * endpoints). Absent on feed DTOs, where nothing renders it.
   */
  quotes?: number | null;
  views?: number | null;
  impressions?: number | null;
  recentReplierAvatars?: string[];
}

export interface PostAttachmentBundle {
  commerce?: CommerceReference[];
  media?: MediaItem[];
  poll?: PollData;
  article?: PostArticleContent;
  sources?: PostSourceLink[];
  location?: GeoJSONPoint;
  event?: PostEventContent;
  room?: PostRoomContent;
  homiioCase?: HomiioCaseReference;
  vibbrEvent?: VibbrEventReference;
  podcast?: PostPodcastContent;
  job?: PostJobContent;
}

/**
 * Maximum number of link-preview cards attached to a single post. Shared by the
 * backend (URL extraction + hydration) and the frontend (composer preview +
 * post rendering) so the two cannot diverge on how many links a post shows.
 */
export const MAX_POST_DOCUMENTS = 4;

/** Most post ids one `POST /posts/documents` call accepts. */
export const MAX_POST_DOCUMENTS_BATCH = 50;

/**
 * Most ancestors `GET /posts/:id/ancestors` walks up a reply chain: the
 * post-detail thread's safety ceiling against a runaway or cyclic chain.
 */
export const MAX_POST_ANCESTORS = 30;

/** Most post ids one `GET /posts/batch?ids=` read accepts. */
export const MAX_POST_BATCH = 25;

/**
 * `GET /posts/:id/ancestors` and `GET /posts/batch` response.
 *
 * Ancestors are ordered root first, ending at the immediate parent, and stop at
 * the first one this viewer may not read. A batch keeps the requested order and
 * omits posts the viewer may not read or that do not exist — the two are not
 * distinguishable, exactly as `GET /posts/:id` answers both with a 404.
 */
export interface PostListResponse {
  items: HydratedPost[];
}

/** `POST /posts/documents` body: the posts whose cards were still pending. */
export interface PostDocumentsRequest {
  ids: string[];
}

/**
 * `POST /posts/documents` response, keyed by post id. A post the viewer may not
 * read, or that no longer exists, is simply absent.
 */
export interface PostDocumentsResponse {
  posts: Record<string, { documents: ClarityDocument[]; documentsPending?: boolean }>;
}

/** `POST /posts/link-previews` body: the links the composer found in a draft. */
export interface LinkPreviewRequest {
  urls: string[];
}

/**
 * `POST /posts/link-previews` response: one entry per requested URL that has a card,
 * in request order. URLs still being indexed are listed in `pending`.
 */
export interface LinkPreviewResponse {
  previews: { url: string; document: ClarityDocument }[];
  pending: string[];
}

export interface PostFeedContext {
  reason?: string;
  position?: number;
  parentThreadId?: string;
  isThreadParent?: boolean;
}

/**
 * "This post has been corrected, N times, most recently then."
 *
 * A channel is a publication: its posts stay editable for their whole life, and
 * that is only acceptable because every change to the body leaves a trail a
 * reader can open. This summary is the part that rides on every post — enough to
 * render the marker and nothing more. The versions themselves are a separate,
 * paginated read (`GET /posts/:id/corrections` →
 * {@link PostCorrectionsResponse}), because a post corrected twenty times would
 * otherwise put twenty superseded bodies on every feed row that shows it.
 *
 * Present ONLY on a post that has actually been corrected, and in practice only
 * on a channel post: a personal post keeps its 30-minute edit window, whose whole
 * premise is that the change happens before the post has really been read, and
 * attaching a permanent public trail to it would change that bargain.
 */
export interface PostCorrectionSummary {
  /**
   * How many corrections have been MADE — never how many superseded bodies are
   * still readable. Retention bounds the second number; this one only grows, so
   * a publication cannot be made to look like it rewrote itself less often than
   * it did.
   */
  count: number;
  /**
   * When the most recent correction was made, ISO-8601. Distinct from
   * {@link PostMetadataState.updatedAt}, which also moves for a pin, a lane
   * change or a settings write.
   */
  lastCorrectedAt: string;
}

/**
 * One superseded version of a post's body.
 *
 * The body is the one that was REPLACED, so revision 1 is the post as first
 * published and the live post is the newest version — a reader reconstructs the
 * whole history as `[…corrections, the post itself]` with nothing duplicated.
 *
 * There is deliberately no author field. A channel's writer is disclosed only
 * when the channel opts in (`signPosts`), and a correction is made by exactly
 * such a writer, so naming one here would route around that setting.
 */
export interface PostCorrection {
  /**
   * 1-based, in the order the corrections happened. A GAP means an intermediate
   * version was dropped by retention — the numbering is never reassigned, so the
   * gap is visible rather than silent.
   */
  revision: number;
  /** The primary rendition as it read before this correction replaced it. */
  previousText: string;
  /** When this correction was made, ISO-8601. */
  correctedAt: string;
}

/** The full correction trail of one post. */
export interface PostCorrectionsResponse {
  postId: string;
  /**
   * Corrections MADE, oldest first — the same number as
   * {@link PostCorrectionSummary.count}. May exceed `corrections.length` when
   * retention has dropped intermediate versions.
   */
  total: number;
  /** The versions still readable, oldest first. */
  corrections: PostCorrection[];
}

export interface PostMetadataState {
  visibility: PostVisibility;
  replyPermission?: ReplyPermission[];
  reviewReplies?: boolean;
  quotesDisabled?: boolean;
  isPinned?: boolean;
  /**
   * Set once the post's BODY has been replaced — by its author inside the
   * 30-minute window, or by an inbound federated `Update`. A lane move, a pin or
   * a settings write never sets it, so this is narrower than
   * {@link PostMetadataState.updatedAt} moving.
   *
   * The flag is the whole disclosure. There is deliberately NO `editHistory`
   * here: the superseded bodies are stored but not public, so no field exists
   * for a renderer to paint one, and a reader learns only that the post is not
   * what it first said. A publication owes more than that, and pays it through
   * {@link PostMetadataState.corrections} — an openable trail, on posts that
   * carry one.
   */
  isEdited?: boolean;
  isSensitive?: boolean;
  /**
   * Content-warning label from a federated source (ActivityPub `summary`). Set on
   * federated posts carrying a CW; the frontend renders it as a spoiler header.
   */
  spoilerText?: string;
  hideEngagementCounts?: boolean;
  isThread?: boolean;
  /**
   * Top-level ActivityPub primary language (`postClassification.languages[0]`).
   * Absent when no language could be determined.
   */
  language?: string;
  /**
   * ALL detected/declared ISO 639-1 languages (primary first), from the canonical
   * `postClassification.languages` array. Consumers doing language-match (e.g. the
   * feed language tuner) read this array with any-overlap semantics; the single
   * {@link PostMetadataState.language} is the protocol-facing primary.
   */
  languages?: string[];
  mentions?: string[];
  /**
   * The Oxy user ids a `direct` post is addressed to (its author excluded).
   * Present only on a direct post, which only its author and these recipients
   * can read.
   */
  recipients?: string[];
  hashtags?: string[];
  createdAt: string;
  updatedAt: string;
  /**
   * The post's public correction trail, when it has one. Absent — not a zeroed
   * object — on a post that has never been corrected, so a renderer's presence
   * check is the whole condition for showing the marker.
   */
  corrections?: PostCorrectionSummary;
  status?: PostPublicationStatus;
  /**
   * When a `scheduled` post is due to publish, ISO-8601. Present ONLY on a post
   * that carries one, which in practice means `status === 'scheduled'` — and
   * hydration drops an unpublished post for everyone except its owner and its
   * accepted/pending collaborators, so this never reaches a third party.
   */
  scheduledFor?: string;
}

/**
 * "This post is a reply, and this is what it answers."
 *
 * The SINGLE carrier of reply context. It rides on the POST, not on the feed
 * slice that happens to contain it, because a post is a reply as a property of
 * itself — independent of which surface renders it. Before this existed the only
 * carrier was `FeedSliceReason.replyContext`, which the server emits solely for
 * feeds whose definition opted in (`execution.replyContext`) and never at all on
 * the response paths that return no slices (the popular fallback, ordered feeds,
 * feed generators). Every other surface that renders a post — search, saved,
 * insights, the scheduled-post preview, the thread view — had no access to it,
 * so a reply on those surfaces was indistinguishable from a top-level post.
 *
 * Present on every post that is a reply, decided by the server's one definition
 * of the concept (`isReplyPost`), which counts a federated reply whose
 * `inReplyTo` never resolved locally. `parentAuthor` is therefore optional and
 * the empty object is meaningful: "this is a reply, but we cannot say to whom".
 *
 * ONE exclusion: a reply to its OWN author's post — a self-thread continuation —
 * carries no `replyContext` at all. It is a reply, but it is rendered as a
 * THREAD (connector line, "Show this thread"), and a "Replying to @themselves"
 * header on every post after the first is noise on a very common shape. The
 * server decides this because only it holds both authoritative author ids: a
 * post's `user.id` is a degraded, post-id based placeholder for orphan federated
 * posts, so a client-side comparison would silently never match on exactly those.
 *
 * Note this is narrower than "present iff the post is a reply" — consumers that
 * need the raw fact should read {@link HydratedPostSummary.parentPostId}. What
 * this field answers is "does this row need to tell the reader what it answers".
 *
 * The local parent id is NOT repeated here — it is already
 * {@link HydratedPostSummary.parentPostId}, and one value with two spellings is
 * how carriers drift apart. This object answers only "to WHOM", which nothing
 * else on the DTO carries.
 */
export interface PostReplyContext {
  /**
   * The parent's author. Absent when the parent is not held locally (an
   * unresolved federated `inReplyTo`), AND when the viewer's own ACL denies the
   * parent — naming the author of a post this viewer was just refused would leak
   * both its existence and its writer, so the same gate that drops a post from a
   * response drops its authorship here.
   */
  parentAuthor?: PostUser;
}

/**
 * ONE VARIANT of a cross-posted piece of writing, as the card reads it.
 *
 * A creator who publishes the same photo and caption to Instagram and to Threads
 * produces two real objects with independent permalinks, replies, likes, edits
 * and moderation state. Mention stores both and renders ONE — this is how the
 * rendered card names the others, and how a reader reaches them.
 */
export interface CrosspostVariant {
  /** The network's identity domain — `instagram.com`, `threads.net`. */
  network: string;
  /**
   * The network's display name — `Instagram`, `Threads`.
   *
   * Sent by the server rather than mapped in the renderer: which domains are
   * which networks is federation's declaration, and a second copy in the client
   * is a copy that goes stale the day a network is added. These are proper
   * nouns, so they are deliberately NOT translated.
   */
  label: string;
  /** The Mention post id of this variant — an INTERNAL `/p/<id>` route. */
  postId: string;
  /** True for the one variant the card is rendering. Exactly one is true. */
  rendered: boolean;
}

/**
 * The provenance of a collapsed cross-post: every network it exists on, in a
 * stable order.
 *
 * It names the whole set rather than only the hidden half, because
 * `Instagram · Threads` tells a reader what happened — one thing was published
 * twice — where "also on Threads" reads as a second, different post.
 *
 * Engagement is deliberately NOT aggregated anywhere in this shape. Each card
 * renders its own variant's likes, replies and boosts, because those belong to
 * one object on one network and summing them would present a number no platform
 * ever reported.
 */
export interface CrosspostProvenance {
  /** Every variant, the rendered one included, in a deterministic order. */
  variants: CrosspostVariant[];
}

/**
 * The platforms a user can bring their old posts from (Oxy Move, see the
 * backend's `docs/import.mdx`).
 *
 * ONE declaration: the backend derives the `post_imports.platform` CHECK from
 * this tuple, the ingest API validates against it, and the client names the
 * platform from {@link IMPORT_PLATFORM_LABELS}. Adding a platform is one entry
 * here plus a migration that widens the CHECK.
 */
export const IMPORT_PLATFORMS = [
  'mastodon',
  'bluesky',
  'threads',
  'instagram',
  'x',
  'facebook',
  'medium',
  'substack',
  'telegram',
] as const;

export type ImportPlatform = (typeof IMPORT_PLATFORMS)[number];

/**
 * Display names for {@link IMPORT_PLATFORMS}. Proper nouns, so deliberately NOT
 * translated — the sentence around them is.
 */
export const IMPORT_PLATFORM_LABELS: Record<ImportPlatform, string> = {
  mastodon: 'Mastodon',
  bluesky: 'Bluesky',
  threads: 'Threads',
  instagram: 'Instagram',
  x: 'X',
  facebook: 'Facebook',
  medium: 'Medium',
  substack: 'Substack',
  telegram: 'Telegram',
};

/**
 * Where an IMPORTED post was first published. Carried on the DTO; the app does
 * not render it, so an imported post reads as an ordinary post of its account.
 *
 * An imported post is an ordinary native post of its author: it has its own
 * Mention id, replies, likes and moderation state. This only records where it
 * came from, and `sourceUrl` is the original permalink on that platform.
 */
export interface PostImportProvenance {
  platform: ImportPlatform;
  sourceUrl: string;
}

/** A catalog film's post's film: the slug it is named by (its page is `/watch/<post id>`). */
export interface HydratedPostFilm {
  slug: string;
}

export interface HydratedPostSummary {
  paidPromotion?: PaidPromotion;
  promotionBalance?: PromotionBalance;
  /**
   * Set on a post that may never be boosted, because of the licence of the live room it attaches.
   * It has no Boost button and no amount.
   */
  promotionBarred?: true;
  id: string;
  /**
   * Set on a published catalog film's post: which film it is. The app opens it at the film's page,
   * never as an uploaded video (a repost or quote of a film, a reply's parent).
   */
  film?: HydratedPostFilm;
  content: PostContent;
  attachments: PostAttachmentBundle;
  /**
   * Link-preview cards for the post text, in text order, capped at
   * {@link MAX_POST_DOCUMENTS}: one Clarity document per link Clarity has
   * indexed. Each document's `requestedUrl` is the exact URL from this post's
   * selected text that was resolved; `canonicalUrl` and article metadata retain
   * Clarity's values. This associates a source-only card with its later metadata
   * even when Clarity first indexed the document through another URL alias.
   * A link Clarity has not finished yet has no entry here (see
   * {@link documentsPending}); a link it gave up on never gets one. Absent or
   * empty when metadata hydration was not requested or every link is
   * deliberately suppressed.
   */
  documents?: ClarityDocument[];
  /**
   * True when at least one of the post's links is still being indexed, so
   * {@link documents} is missing cards that will exist shortly. The app asks
   * `POST /posts/documents` for these posts again instead of treating the
   * missing cards as final. Absent when every card is settled.
   */
  documentsPending?: boolean;
  /** Primary author (owner) — backward-compatible single-author field. */
  user: PostUser;
  /**
   * Everyone the byline NAMES, for multi-author header rendering: the owner,
   * then each accepted collaborator, then — on a post published by a `channel`
   * account that sets `signPosts` — the human who wrote it (`role: 'writer'`).
   *
   * The writer is disclosed HERE or not at all: there is deliberately no
   * `writtenByOxyUserId` on this DTO. Shipping the raw id whenever the column
   * holds one would end the anonymity of every channel that did NOT opt in,
   * whatever a renderer then chose to draw — so the decision is made once, on
   * the server, and an undisclosed writer never crosses the wire.
   *
   * `user` stays the CHANNEL either way. The channel is the signature; the
   * writer is a second author, never the primary.
   */
  authors: HydratedAuthor[];
  /** Full authorship state when the viewer is a participant. */
  authorship?: PostAuthorshipEntry[];
  engagement: PostEngagementSummary;
  viewerState: PostViewerState;
  permissions: PostPermissions;
  metadata: PostMetadataState;
  /**
   * The other networks this piece of writing was published to, when it is part
   * of a cross-post equivalence cluster — what the card renders as a quiet
   * `Instagram · Threads` provenance row.
   *
   * ABSENT for the overwhelming majority of posts, and absent for a post that is
   * in no cluster. See {@link CrosspostProvenance}.
   */
  crosspost?: CrosspostProvenance;
  /**
   * Where this post was first published, when it was IMPORTED from another
   * platform (Oxy Move). ABSENT for every post written on Mention or federated in.
   * See {@link PostImportProvenance}.
   */
  importedFrom?: PostImportProvenance;
  /**
   * The author's lane for this post, when it has one — what the name row renders
   * as a `› Lane name` chip after the time.
   *
   * It rides on the DTO rather than arriving as a render prop on purpose: a
   * recycled row that kept the previous row's lane is a class of bug the DTO
   * makes unreachable.
   */
  lane?: LaneSummary;
  /**
   * The community this post was published in — a federated ActivityPub `Group`
   * (a Lemmy, PieFed or Mbin community), resolved like any other account. `user`
   * stays the post's writer; the card renders this as an "in !community"
   * context row. ABSENT for every post written outside a community.
   */
  community?: PostUser;
  /**
   * There is deliberately NO `channel` field here.
   *
   * A channel is an Oxy account, so a channel post is authored BY it: `user` IS
   * the channel, with its real avatar, name and `/c/<handle>` identity. The
   * previous shape carried the channel alongside a DELIBERATELY DEGRADED `user`,
   * because Oxy owns identity and no `PostUser` could be fabricated from a
   * Mention-local channel row — which is exactly the workaround this replaced.
   * Anything re-adding a channel field is re-introducing a second identity for a
   * post, and the renderer would once again have to choose between them.
   */
  parentPostId?: string;
  /**
   * The languages the post is targeted at ({@link Post.audienceLanguages});
   * absent when it is untargeted.
   */
  audienceLanguages?: string[];
  /**
   * Set on every post that IS a reply, on every surface, whatever the feed did
   * with slicing. Its PRESENCE is the reply marker — which `parentPostId` alone
   * cannot be, because a federated reply whose `inReplyTo` never resolved is a
   * reply with no local parent. See {@link PostReplyContext}.
   */
  replyContext?: PostReplyContext;
  /**
   * The community note CrowdSource shows under this post, when it has one.
   * Absent for almost every post. See `communityNotes.ts` for who owns it.
   */
  communityNote?: CommunityNoteSummary;
}

export interface HydratedRepostContext {
  /**
   * The boosted original. `null` ONLY when the original is genuinely gone
   * (deleted or never imported) — paired with `unavailable: true`. A boost has an
   * empty body, so the client renders an "unavailable" placeholder rather than a
   * blank card. When the original exists this is always populated.
   */
  originalPost: HydratedPostSummary | null;
  actor: PostUser;
  /**
   * True when the boosted original no longer exists (deleted/never-imported), so
   * `originalPost` is null. Distinct from a boost whose original is hidden from
   * THIS viewer by an ACL/visibility check — that yields `boost: null` (the
   * original's existence is not revealed), not an `unavailable` placeholder.
   */
  unavailable?: boolean;
  reason?: string;
}

export interface HydratedPost extends HydratedPostSummary {
  originalPost?: HydratedPostSummary | null;
  quotedPost?: HydratedPostSummary | null;
  /** A quote's subject cannot be shown. Reveals no target identity or reason. */
  quotedPostUnavailable?: boolean;
  /**
   * The URLs that name the quoted post (its federation URL, AP id, our `/p/<id>`).
   * A body link to one is the quote embed itself, so no link card is drawn for it.
   */
  quotedPostUrls?: string[];
  repost?: HydratedRepostContext | null;
  /** @deprecated Same value as `repost`, emitted for clients shipped before the rename. */
  boost?: HydratedRepostContext | null;
  context?: PostFeedContext;
}

/**
 * One item of `GET /feed/replies/:parentId`: a post, with what the parent's author marked on it.
 * Kept off {@link HydratedPost} because no other surface carries these.
 */
export interface ReplyFeedItem extends HydratedPost {
  /** The reply the parent's author pinned. It leads the first page, whatever the sort. */
  pinned?: boolean;
  /** The parent's author hearted this reply. */
  creatorHeart?: boolean;
  /**
   * The reply's author has a negative Ethos, so the reader folds it under "show more". Only ever `true`, and
   * only while Oxy's Ethos scoring is on: absent for every author at or above zero, and for the reader's own replies.
   * A fold hides nothing from a reader who opens it.
   */
  ethosFolded?: boolean;
}

/**
 * Beside the `items` of `GET /feed/replies/:parentId` for a post imported from another network: Mention
 * is copying the replies its origin lists under it (`importing`), or could not just now (`failed`; reading
 * the replies again retries). Absent otherwise, and then an empty list means no replies.
 */
export interface ReplyFeedOrigin {
  status: 'importing' | 'failed';
  /** The network the replies are read from. */
  network: 'bluesky';
}

/**
 * One private-mention conversation in `GET /posts/private-mentions`: the direct
 * posts the viewer wrote or was sent, grouped by thread root. Open it with the
 * ordinary thread reads (`GET /posts/:rootId`, `GET /feed/replies/:rootId`),
 * which admit only its participants.
 */
export interface PrivateMentionConversation {
  /** The thread root — the conversation's id. */
  rootId: string;
  /** ISO time of the newest post in it. */
  lastActivityAt: string;
  /** How many of its posts the viewer takes part in. */
  postCount: number;
  /** Everyone in it besides the viewer (Oxy user ids): the latest post's author and recipients. */
  participantIds: string[];
  /** The newest post, hydrated for the viewer. */
  latestPost: HydratedPost;
}

export interface PrivateMentionConversationsResponse {
  items: PrivateMentionConversation[];
  hasMore: boolean;
  /** Opaque; pass back as `cursor` for the next page. */
  nextCursor?: string;
}
