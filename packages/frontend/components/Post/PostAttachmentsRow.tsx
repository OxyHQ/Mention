import { CommerceCard } from './Attachments/CommerceCard';
import type { HomiioCaseReference } from '@mention/shared-types/homiio';
import type { VibbrEventReference } from '@mention/shared-types/vibbr';
import { HomiioCaseCard } from './Attachments/HomiioCaseCard.bloom';
import { VibbrEventCard } from './Attachments/VibbrEventCard.bloom';
import React, { useRef, useMemo, useCallback, useEffect } from 'react';
import {
  ScrollView,
  StyleSheet,
  type GestureResponderEvent,
  Dimensions,
  Platform,
  View,
  type ViewStyle,
  type ScrollViewInstance,
  type ViewInstance,
} from 'react-native';
import { oxyServices } from '@/lib/oxyServices';
import type {
  HydratedPostSummary,
  PollData,
  PostAttachmentDescriptor,
  ClarityDocument,
  PostPodcastContent,
  PostJobContent,
} from '@mention/shared-types/post';
import type { GeoJSONPoint } from '@mention/shared-types/common';
import { MEDIA_VARIANT_THUMB, MEDIA_VARIANT_FULL } from '@mention/shared-types/post';
import { useRouter } from '@/lib/navigation/router';
import JobCard from '@/components/Post/JobCard';
import { PostPodcastAttachment } from '@/components/Podcast/PostPodcastAttachment.bloom';
import { MEDIA_CARD_RADIUS } from '@/utils/composeUtils';
import { LazyZoomableGallery } from '@/components/common/LazyZoomableGallery';
import { galleryPostPermalink } from '@/utils/gallerySharePermalink';
import { videoPosterUrl } from '@/utils/mediaUrls';
import { readMediaAspectRatio } from '@/utils/mediaTypes';
import type {
  ZoomableMediaGalleryHandle,
  GalleryImage,
  MeasureThumb,
  MeasuredRect,
} from '@oxy.so/bloom/zoomable-media-gallery';
import { useMediaFlight, hasFlight, releaseFlight } from '@oxy.so/bloom/media-flight';
import {
  holdAcrossTransition,
  peekVideoPlayer,
  videoPlayerKey,
} from '@/stores/videoPlayerRegistry';
import { measurePanelSurface } from '@/components/shell/panelSurface';
import { createLogger } from '@oxy.so/core/logger';
import type { RegisterThumbHost } from '@/components/Post/Attachments/PostAttachmentMedia';
import {
  PostAttachmentArticle,
  PostAttachmentLink,
  PostAttachmentExternalEmbed,
  PostAttachmentMedia,
  PostAttachmentPoll,
  PostAttachmentNested,
  PostAttachmentEvent,
  PostAttachmentRoom,
} from './Attachments';
import { parseEmbedPlayerFromUrl, canEmbed, type EmbedPlayerParams } from '@/utils/embedPlayer';
import { documentByline, postLinkCards } from '@/utils/postLinkCards';
import { useExternalEmbedsStore } from '@/stores/externalEmbedsStore';
import { useReaderStateStore } from '@/stores/readerStateStore';
import type { NestedPostRenderer } from './Attachments/PostAttachmentNested';
import type { OpenPostPanel } from '@/components/Post/postEngagementContext';
import { toElement } from '@oxy.so/bloom-language/core';

// Runtime media reference. The server now resolves final URLs (`url`, `thumbUrl`,
// `posterUrl`, `fullUrl`); `id` remains for the legacy fallback path (old cached
// responses).
interface MediaObj {
  id: string;
  type: 'image' | 'video' | 'gif';
  /** Author-authored accessibility description (Bluesky-style "ALT"). Images only. */
  alt?: string;
  width?: number;
  height?: number;
  aspectRatio?: number;
  orientation?: 'portrait' | 'landscape' | 'square';
  durationSec?: number;
  url?: string;
  thumbUrl?: string;
  posterUrl?: string;
  /** Adaptive stream, emitted by the server only once the ladder is ready. */
  hlsUrl?: string;
  fullUrl?: string;
}
interface Props {
  media?: MediaObj[];
  attachments?: PostAttachmentDescriptor[];
  nestedPost?: HydratedPostSummary | null;
  /** Supplied by the post owner so quotes render without a circular lazy import. */
  renderNestedPost?: NestedPostRenderer;
  openPostEngagement?: OpenPostPanel | null;
  leftOffset?: number;
  pollId?: string;
  pollData?: PollData | null;
  nestingDepth?: number;
  postId?: string;
  article?: { articleId?: string; title?: string; body?: string } | null;
  onArticlePress?: (() => void) | null;
  event?: {
    eventId?: string;
    name: string;
    date: string;
    location?: string;
    description?: string;
  } | null;
  onEventPress?: (() => void) | null;
  room?: {
    roomId: string;
    title: string;
    status?: 'scheduled' | 'live' | 'ended';
    topic?: string;
    host?: string;
  } | null;
  onRoomPress?: (() => void) | null;
  homiioCase?: HomiioCaseReference | null;
  vibbrEvent?: VibbrEventReference | null;
  podcast?: PostPodcastContent | null;
  /** Denormalized Mention job attachment — see `PostJobContent`. */
  job?: PostJobContent | null;
  location?: GeoJSONPoint | null;
  text?: string;
  /**
   * Resolved previews for the links in the post body, in text order (the backend
   * caps them at `MAX_POST_DOCUMENTS`). Each one renders its own card; only
   * the FIRST embeddable link becomes an inline player — see `primaryEmbedIndex`.
   */
  documents?: ClarityDocument[];
  /** URLs of the quoted post the row embeds; a link to it gets no card. */
  quotedUrls?: readonly string[];
  /**
   * Per-post sensitivity flag. When true, every image/video/gif cell renders
   * behind its own blurred "Tap to reveal" cover that the viewer uncovers
   * independently, and a link renders as a card without its picture or an inline
   * player. Other attachments (polls, articles…) are unaffected.
   */
  sensitive?: boolean;
  style?: ViewStyle;
}

type AttachmentItem =
  | { type: 'poll' }
  | { type: 'article' }
  | { type: 'event' }
  | { type: 'room' }
  | { type: 'homiioCase' }
  | { type: 'vibbrEvent' }
  | { type: 'podcast' }
  | { type: 'job' }
  | { type: 'commerce'; referenceId: string }
  | {
      type: 'link';
      url: string;
      title?: string;
      description?: string;
      image?: string;
      siteName?: string;
      author?: string;
      embedParams?: EmbedPlayerParams;
    }
  | {
      type: 'video';
      mediaId: string;
      src: string;
      fallbackSrc?: string;
      poster?: string;
      width?: number;
      height?: number;
      aspectRatio?: number;
      orientation?: 'portrait' | 'landscape' | 'square';
      durationSec?: number;
    }
  | {
      type: 'gif';
      mediaId: string;
      src: string;
      width?: number;
      height?: number;
      aspectRatio?: number;
    }
  | {
      type: 'image';
      mediaId: string;
      src: string;
      fullSrc: string;
      mediaType: 'image' | 'gif';
      alt?: string;
      width?: number;
      height?: number;
      aspectRatio?: number;
      orientation?: 'portrait' | 'landscape' | 'square';
    };

/**
 * Compare the fields rendered by a card, including metadata arriving after its
 * URL. Equivalent documents do not make the row re-render; enrichment does.
 */
const areClarityDocumentsEqual = (a?: ClarityDocument[], b?: ClarityDocument[]): boolean => {
  if (a === b) return true;
  const prev = a ?? [];
  const next = b ?? [];
  if (prev.length !== next.length) return false;
  return prev.every(
    (preview, index) =>
      preview.canonicalUrl === next[index].canonicalUrl &&
      preview.requestedUrl === next[index].requestedUrl &&
      preview.title === next[index].title &&
      preview.description === next[index].description &&
      preview.imageUrl === next[index].imageUrl &&
      preview.publisher === next[index].publisher,
  );
};

const logger = createLogger('PostAttachmentsRow');

/** The one height every item of a multi-item row shares. */
const ROW_HEIGHT = 200;
/** The shared height of a row holding a poll or a video podcast. */
const TALL_ROW_HEIGHT = 264;

/**
 * Ceiling on each leg of the hand-off before the tap goes through regardless.
 * Short enough that a viewer whose transition failed feels a normal tap rather
 * than a stall, long enough that a measurement and a surface commit on a slow
 * device still make it.
 */
const FLIGHT_STEP_TIMEOUT_MS = 250;

const PostAttachmentsRow: React.FC<Props> = React.memo(
  ({
    media,
    attachments,
    nestedPost,
    renderNestedPost,
    openPostEngagement,
    leftOffset = 0,
    pollId,
    pollData,
    nestingDepth = 0,
    postId,
    article,
    onArticlePress,
    event,
    onEventPress,
    room,
    onRoomPress,
    podcast,
    homiioCase,
    vibbrEvent,
    job,
    text,
    documents,
    quotedUrls,
    sensitive,
    style,
  }) => {
    const router = useRouter();
    // The legacy media-URL fallback (old cached DTOs without server-resolved
    // URLs) needs only the app's one OxyServices instance — the same object
    // OxyProvider holds — not a subscription to the whole auth context, which
    // re-rendered every mounted attachment row on any session change (#1103).
    const mediaArray = useMemo(() => (Array.isArray(media) ? media : []), [media]);
    const attachmentDescriptors = useMemo(
      () => (Array.isArray(attachments) ? attachments : []),
      [attachments],
    );

    const hasPoll = useMemo(() => Boolean(pollId || pollData), [pollId, pollData]);
    const hasArticle = useMemo(
      () => Boolean(article && (article.title?.trim?.() || article.body?.trim?.())),
      [article],
    );
    const hasEvent = useMemo(() => Boolean(event && event.name?.trim?.()), [event]);
    const hasRoom = useMemo(() => Boolean(room?.roomId), [room]);
    const hasHomiioCase = Boolean(homiioCase?.caseId);
    const hasVibbrEvent = Boolean(vibbrEvent?.eventId);
    const hasPodcast = useMemo(() => Boolean(podcast?.syraPodcastId), [podcast]);
    const hasJob = useMemo(() => Boolean(job?.mentionJobId), [job]);
    const linkItems = useMemo<AttachmentItem[]>(
      () =>
        postLinkCards(text, documents, quotedUrls).map(({ url, document }) => ({
          // A source link is actionable even when indexing has not produced any
          // metadata. Only Clarity documents supply article titles and cover images.
          type: 'link',
          url,
          title: document?.title,
          description: document?.description,
          image: document?.imageUrl,
          siteName: document?.publisher,
          author: documentByline(document),
          embedParams: parseEmbedPlayerFromUrl(url),
        })),
      [text, documents, quotedUrls],
    );

    // Resolve a media reference to a final render URL for a given context:
    //  - `thumb`: the post media card / grid thumbnail (server `thumbUrl`).
    //  - `large`: the fullscreen lightbox image (server `fullUrl`, falling back to
    //    `url`) — a larger variant than the thumb, NOT the raw original.
    //  - `playable`: the video source (server `url`).
    // Prefers the server-resolved final URLs; the legacy client resolver is only a
    // fallback for old in-memory/cached responses missing the new fields, and it
    // requests the SAME variant the server now uses for that context so the two
    // paths agree (the `MEDIA_VARIANT_*` taxonomy in `@mention/shared-types`).
    const resolveMediaSrc = useCallback(
      (mediaItem: MediaObj, context: 'thumb' | 'large' | 'playable') => {
        const isGif = mediaItem.type === 'gif';
        if (context === 'playable') {
          const serverUrl = mediaItem.url || mediaItem.thumbUrl;
          if (serverUrl) return serverUrl;
        } else if (isGif) {
          // GIFs animate only at the no-variant original; the thumb/full image
          // variants are static first-frame webp. Prefer the original for every
          // display context (card + lightbox).
          const serverUrl = mediaItem.url || mediaItem.fullUrl || mediaItem.thumbUrl;
          if (serverUrl) return serverUrl;
        } else if (context === 'large') {
          const serverUrl = mediaItem.fullUrl || mediaItem.url || mediaItem.thumbUrl;
          if (serverUrl) return serverUrl;
        } else {
          const serverUrl = mediaItem.thumbUrl || mediaItem.url;
          if (serverUrl) return serverUrl;
        }
        const id = String(mediaItem.id || '');
        if (!id) return '';
        const fallbackVariant =
          context === 'playable' || isGif
            ? undefined
            : context === 'large'
              ? MEDIA_VARIANT_FULL
              : MEDIA_VARIANT_THUMB;
        try {
          return oxyServices.assets.renderUrl(id, fallbackVariant);
        } catch {
          return id;
        }
      },
      [],
    );

    const attachmentItems = useMemo(() => {
      const results: AttachmentItem[] = [];
      const mediaById = new Map<string, MediaObj>();
      const usedMedia = new Set<string>();

      mediaArray.forEach((m) => {
        if (m?.id) {
          mediaById.set(String(m.id), m);
        }
      });

      const addMediaItem = (mediaId: string, explicitType?: 'image' | 'video' | 'gif') => {
        const id = String(mediaId || '');
        if (!id || usedMedia.has(id)) return;
        const mediaItem = mediaById.get(id);
        if (!mediaItem) return;
        usedMedia.add(id);
        const resolvedType = explicitType || mediaItem.type || 'image';
        const persistedDims = {
          ...(mediaItem.width !== undefined ? { width: mediaItem.width } : {}),
          ...(mediaItem.height !== undefined ? { height: mediaItem.height } : {}),
          ...(mediaItem.aspectRatio !== undefined ? { aspectRatio: mediaItem.aspectRatio } : {}),
          ...(mediaItem.orientation !== undefined ? { orientation: mediaItem.orientation } : {}),
          ...(mediaItem.durationSec !== undefined ? { durationSec: mediaItem.durationSec } : {}),
        };
        if (resolvedType === 'video') {
          const original = resolveMediaSrc(mediaItem, 'playable');
          if (!original) return;
          // The adaptive stream when the server has one — the same preference as
          // the reel, so a flight into it carries the same source — falling back
          // to the original once if the stream fails. On every platform: the
          // ladder is Oxy's H.264 transcode, which every browser decodes (Safari
          // natively, the rest through hls.js), while the uploaded original may
          // be VP9 or AV1, which an iPhone cannot play at all.
          const hls = mediaItem.hlsUrl;
          const src = hls || original;
          const fallbackSrc = hls ? original : undefined;
          // Poster: prefer the server-resolved final `posterUrl`; fall back to the
          // legacy client resolver from the RAW media id when absent (old data).
          const poster = mediaItem.posterUrl || videoPosterUrl(id, oxyServices);
          results.push({ type: 'video', mediaId: id, src, fallbackSrc, poster, ...persistedDims });
        } else if (resolvedType === 'gif') {
          // Federated gifs carry an absolute http URL as their media id — a <video>
          // can't play a remote `.gif`, so keep the animated-gif image render (via
          // the proxy). Native gifs are an Oxy fileId pointing at an mp4: render an
          // inline looping muted video (≈10–20× smaller, hardware-decoded).
          if (/^https?:\/\//i.test(id)) {
            const src = resolveMediaSrc(mediaItem, 'thumb');
            if (!src) return;
            const fullSrc = resolveMediaSrc(mediaItem, 'large') || src;
            results.push({
              type: 'image',
              mediaId: id,
              src,
              fullSrc,
              mediaType: 'gif',
              ...persistedDims,
            });
          } else {
            const src = resolveMediaSrc(mediaItem, 'playable');
            if (!src) return;
            results.push({ type: 'gif', mediaId: id, src, ...persistedDims });
          }
        } else {
          // Thumbnail for the in-feed card; a larger variant for the lightbox so
          // opening fullscreen upgrades the image instead of reusing the thumb.
          const src = resolveMediaSrc(mediaItem, 'thumb');
          if (!src) return;
          const fullSrc = resolveMediaSrc(mediaItem, 'large') || src;
          const alt =
            typeof mediaItem.alt === 'string' && mediaItem.alt.trim() ? mediaItem.alt : undefined;
          results.push({
            type: 'image',
            mediaId: id,
            src,
            fullSrc,
            mediaType: 'image',
            alt,
            ...persistedDims,
          });
        }
      };

      if (attachmentDescriptors.length) {
        attachmentDescriptors.forEach((descriptor) => {
          if (!descriptor) return;
          switch (descriptor.type) {
            case 'poll':
              if (hasPoll && !results.some((item) => item.type === 'poll')) {
                results.push({ type: 'poll' });
              }
              break;
            case 'article':
              if (hasArticle && !results.some((item) => item.type === 'article')) {
                results.push({ type: 'article' });
              }
              break;
            case 'event':
              if (hasEvent && !results.some((item) => item.type === 'event')) {
                results.push({ type: 'event' });
              }
              break;
            case 'room':
              if (hasRoom && !results.some((item) => item.type === 'room')) {
                results.push({ type: 'room' });
              }
              break;
            case 'podcast':
              if (hasPodcast && !results.some((item) => item.type === 'podcast')) {
                results.push({ type: 'podcast' });
              }
              break;
            case 'commerce':
              if (
                descriptor.id &&
                !results.some(
                  (item) => item.type === 'commerce' && item.referenceId === descriptor.id,
                )
              )
                results.push({ type: 'commerce', referenceId: descriptor.id });
              break;
            case 'job':
              if (hasJob && !results.some((item) => item.type === 'job')) {
                results.push({ type: 'job' });
              }
              break;
            case 'media':
              if (descriptor.id) {
                addMediaItem(descriptor.id, descriptor.mediaType);
              }
              break;
            default:
              break;
          }
        });
      } else {
        if (hasPoll) results.push({ type: 'poll' });
        if (hasArticle) results.push({ type: 'article' });
        if (hasEvent) results.push({ type: 'event' });
        if (hasRoom) results.push({ type: 'room' });
        if (hasPodcast) results.push({ type: 'podcast' });
        if (hasJob) results.push({ type: 'job' });
      }

      mediaArray.forEach((m) => {
        if (!m?.id) return;
        const id = String(m.id);
        if (usedMedia.has(id)) return;
        addMediaItem(id, m.type);
      });

      if (hasEvent && !results.some((item) => item.type === 'event')) {
        results.push({ type: 'event' });
      }
      if (hasRoom && !results.some((item) => item.type === 'room')) {
        results.push({ type: 'room' });
      }
      if (hasPodcast && !results.some((item) => item.type === 'podcast')) {
        results.push({ type: 'podcast' });
      }
      if (hasHomiioCase) results.push({ type: 'homiioCase' });
      if (hasVibbrEvent) results.push({ type: 'vibbrEvent' });
      if (hasJob && !results.some((item) => item.type === 'job')) {
        results.push({ type: 'job' });
      }

      // Link previews always come last, in text order: they come from the post's
      // text, so the author's own attachments (media, poll, article…) come first.
      results.push(...linkItems);

      return results;
    }, [
      attachmentDescriptors,
      mediaArray,
      hasPoll,
      hasArticle,
      hasEvent,
      hasRoom,
      hasPodcast,
      hasHomiioCase,
      hasVibbrEvent,
      hasJob,
      linkItems,
      resolveMediaSrc,
    ]);

    type Item = AttachmentItem;

    // The quoted post is NOT an item of the row: it is its own block, rendered
    // below the row at the row's full width. A quote card among thumbnails would
    // either be squeezed to their height or break the one-height rule for all of
    // them.
    const items: Item[] = attachmentItems;
    const showNested = Boolean(nestedPost) && nestingDepth < 2;

    const mediaItems = useMemo(
      () =>
        items.filter(
          (item): item is Extract<Item, { type: 'image' | 'video' | 'gif' }> =>
            item.type === 'image' || item.type === 'video' || item.type === 'gif',
        ),
      [items],
    );

    // Index (within `items`) of the ONE link allowed to render an inline player:
    // the first embeddable link the viewer hasn't disabled for its provider. Every
    // other link — embeddable or not — renders as a static preview card, so a post
    // never shows two players. Select the resulting index rather than the prefs
    // object: hydration or a preference for another provider should not rerender
    // every attachment row. The player observes its own preference separately.
    const primaryEmbedIndex = useExternalEmbedsStore((state) =>
      items.findIndex(
        (item) =>
          item.type === 'link' &&
          canEmbed(
            item.embedParams,
            item.embedParams ? state.prefs[item.embedParams.source] : undefined,
          ),
      ),
    );

    // A media cell takes the hero form only when it is the ONLY thing in the row.
    // Derived from what the row actually HOLDS, never from a list of item types
    // that disqualify it: such a list is wrong the moment an attachment type is
    // added and nothing says so. It already was — `event`, `room` and `podcast`
    // were never on it, so a video beside one of those still claimed the hero form
    // while its neighbour was constrained to the card height.
    const hasSingleMedia = items.length === 1 && mediaItems.length === 1;

    // Every item of a multi-item row shares ONE height, so the row reads as one
    // strip rather than a skyline. A poll or a video podcast cannot say anything
    // useful in the standard height, so a row holding one grows for all its items.
    const isSingleItem = items.length === 1;
    const rowHeight = items.some((item) => item.type === 'poll') ? TALL_ROW_HEIGHT : ROW_HEIGHT;
    const rowItemHeight = isSingleItem ? undefined : rowHeight;
    const isTallRow = rowHeight === TALL_ROW_HEIGHT;
    // The same two heights as classes, for the cells that take their size from
    // layout. Literal strings: NativeWind compiles them at build time.
    const rowCellClass = isTallRow ? 'h-[264px]' : 'h-[200px]';
    // The same sizes as a style, for the cells a Bloom card draws.
    const cardCellStyle = (width: number): ViewStyle =>
      isSingleItem ? { width: '100%' } : { width, height: rowHeight };

    const { measureAnchor, flyTo } = useMediaFlight();

    // The still the flying surface shows until the destination's first frame —
    // the same poster the row is already displaying, so the hand-off cannot flash
    // a different image.
    // The playable source per media, so a transition can re-acquire the exact
    // video the row is showing rather than guessing one.
    const mediaSrcById = useMemo(() => {
      const map = new Map<string, string>();
      for (const item of mediaItems) {
        if (item.type === 'video') map.set(item.mediaId, item.src);
      }
      return map;
    }, [mediaItems]);

    const posterByMediaId = useMemo(() => {
      const map = new Map<string, string | undefined>();
      for (const item of mediaItems) {
        if (item.type === 'video') map.set(item.mediaId, item.poster);
      }
      return map;
    }, [mediaItems]);

    // Open the fullscreen reels viewer seeded at the tapped video. The reels route
    // selects the correct media item via the `mediaIndex` query param, so a post
    // containing several videos (or a video among images) opens at the right one.
    const handleVideoPress = useCallback(
      async (mediaId: string) => {
        if (!postId) return;
        const mediaIndex = mediaArray.findIndex((m) => String(m?.id) === String(mediaId));
        const query =
          mediaIndex >= 0 ? `?postId=${postId}&mediaIndex=${mediaIndex}` : `?postId=${postId}`;

        // AWAIT the layer, then navigate — the order is the mechanism, not politeness.
        // `flyTo` resolves once the flying surface has actually committed, which is
        // what puts it in expo-video's mounted set while this row is still there;
        // on web `_synchronizeWithFirstVideo` copies the position from the first
        // element STILL MOUNTED, and against an empty set it silently starts at
        // zero. Bloom resolves the promise on a short timeout too, so a video that
        // never loads delays the push briefly instead of trapping the viewer here.
        //
        // Every step degrades to a plain push: no player (the row never took a
        // lease), no anchor (virtualised away), or a media id we cannot key on all
        // mean there is nothing to carry, not that navigation should fail.
        const flightId = videoPlayerKey(postId, mediaId);
        const player = peekVideoPlayer(flightId);
        let releaseBridge: (() => boolean) | undefined;
        const cancelFlight = () => {
          // Native Bloom owns its flying surface until adoption. On web the
          // persistent PlaybackVideoView holds its own lease during unbinding.
          if (Platform.OS !== 'web' && hasFlight(flightId)) return;
          if (releaseBridge?.()) releaseFlight(flightId);
        };
        if (player) {
          try {
            // Bounded, and on purpose. `measureAnchor` resolves ONLY from inside
            // `measureInWindow`'s callback, so a host node that never calls back —
            // or that has no such method to begin with — leaves this awaiting for
            // ever, and the tap that was meant to open a video does nothing at all.
            // A transition is decoration; it must never be able to swallow the
            // navigation it decorates, so both legs are raced and a failure of
            // either just means no flight.
            const from = await Promise.race([
              measureAnchor(flightId),
              new Promise<null>((resolve) =>
                setTimeout(() => resolve(null), FLIGHT_STEP_TIMEOUT_MS),
              ),
            ]);
            if (from) {
              // Aim at the COLUMN the reel paints in, not at the browser window.
              // On desktop the shell puts every route in a ~592px centre panel
              // while the window is 1100-1920 wide, so targeting the window flew
              // the video to 2.4x the size it lands at and then snapped it back —
              // measured at 385ms of full-window video before the hand-off. On
              // mobile the panel IS the window, so this is the same rect as before.
              //
              // Width comes from the panel and height from the window on purpose:
              // the reel draws the full window height while the panel keeps its
              // gutter, so neither source describes the destination alone.
              const window = Dimensions.get('window');
              const panel = await measurePanelSurface();
              const destination = panel
                ? { x: panel.x, y: 0, width: panel.width, height: window.height }
                : { x: 0, y: 0, width: window.width, height: window.height };
              // Measurement can outlive the origin row. Re-read immediately
              // before taking the bridge; no await separates these operations.
              const livePlayer = peekVideoPlayer(flightId);
              if (livePlayer) {
                releaseBridge = holdAcrossTransition(
                  flightId,
                  mediaSrcById.get(mediaId) ?? '',
                  Platform.OS === 'web' ? () => releaseFlight(flightId) : undefined,
                );
                await Promise.race([
                  flyTo(
                    flightId,
                    destination,
                    { kind: 'video', player: livePlayer, poster: posterByMediaId.get(mediaId) },
                    // The reel letterboxes rather than crops, so the surface stops
                    // cropping on the way in or the picture would jump at the landing.
                    { from, contentFit: 'contain', cornerRadius: 0 },
                  ),
                  new Promise<void>((resolve) => setTimeout(resolve, FLIGHT_STEP_TIMEOUT_MS)),
                ]);
              }
            }
          } catch (error) {
            cancelFlight();
            logger.warn('Video flight skipped; opening the reel without it', {
              postId,
              mediaId,
              error,
            });
          }
        }

        try {
          router.push(`/videos${query}`);
        } catch (error) {
          cancelFlight();
          throw error;
        }
      },
      [postId, mediaArray, router, measureAnchor, flyTo, posterByMediaId, mediaSrcById],
    );

    // Images-only subset (in render order) powering the zoom gallery. Each entry's
    // position is the index the gallery opens at when its thumbnail is tapped;
    // `imageIndexByMediaId` maps a tapped media id to that position. The gallery
    // renders `fullSrc` (a large variant) so opening fullscreen UPGRADES the image
    // while retaining the already visible thumbnail until the large image loads.
    const imageItems = useMemo(
      () =>
        mediaItems.filter(
          (item): item is Extract<typeof item, { type: 'image' }> => item.type === 'image',
        ),
      [mediaItems],
    );
    const galleryImages = useMemo<GalleryImage[]>(
      () =>
        imageItems.map((item) => ({
          uri: item.fullSrc,
          shareUrl: galleryPostPermalink(postId) ?? null,
          previewUri: item.src,
          alt: item.alt,
          aspectRatio: readMediaAspectRatio(item),
        })),
      [imageItems, postId],
    );

    const imageIndexByMediaId = useMemo<Map<string, number>>(() => {
      const map = new Map<string, number>();
      let index = 0;
      mediaItems.forEach((item) => {
        if (item.type === 'image') {
          map.set(item.mediaId, index);
          index += 1;
        }
      });
      return map;
    }, [mediaItems]);

    const galleryRef = useRef<ZoomableMediaGalleryHandle>(null);

    // Registry of thumbnail host nodes keyed by the images-only subset index.
    // Populated via callback refs from each image thumbnail (set on mount, cleared
    // on unmount). `opened` maps the gallery's own indexes back to that space when
    // it was opened on only some of the images.
    const thumbHostsRef = useRef<{ nodes: Map<number, ViewInstance>; opened?: number[] }>({
      nodes: new Map(),
    });

    // Stable per-index callback refs: the same index always returns the same
    // function identity so the host ref is not detached/reattached every render.
    const registerCallbacksRef = useRef<Map<number, RegisterThumbHost>>(new Map());

    const registerThumbHost = useCallback((index: number): RegisterThumbHost => {
      const cache = registerCallbacksRef.current;
      const existing = cache.get(index);
      if (existing) return existing;
      const callback: RegisterThumbHost = (node: ViewInstance | null) => {
        if (node) {
          thumbHostsRef.current.nodes.set(index, node);
        } else {
          thumbHostsRef.current.nodes.delete(index);
        }
      };
      cache.set(index, callback);
      return callback;
    }, []);

    // Measure ANY thumbnail by its images-only subset index for the close
    // fly-back. Resolves null when the host is missing (unmounted/virtualized) so
    // the gallery can fall back to a center fade-out.
    const measureThumb = useCallback<MeasureThumb>((index) => {
      return new Promise<MeasuredRect | null>((resolve) => {
        const { nodes, opened } = thumbHostsRef.current;
        const node = nodes.get(opened?.[index] ?? index);
        if (!node) {
          resolve(null);
          return;
        }
        node.measureInWindow((x, y, width, height) => {
          if (width > 0 && height > 0) {
            resolve({ x, y, width, height });
          } else {
            resolve(null);
          }
        });
      });
    }, []);

    // Open the zoom gallery seeded at the tapped image's index within the
    // images-only subset, animating from the measured thumbnail rect.
    const handleImagePress = useCallback(
      (mediaId: string, rect?: MeasuredRect) => {
        if (galleryImages.length === 0) return;
        const index = imageIndexByMediaId.get(mediaId) ?? 0;
        if (!sensitive) {
          thumbHostsRef.current.opened = undefined;
          galleryRef.current?.open(galleryImages, index, rect);
          return;
        }
        // Swiping must not reveal what a tap did not: the viewer opens on the
        // images the reader uncovered. Read at the press, not subscribed to.
        const revealed = postId
          ? useReaderStateStore.getState().posts.get(postId)?.revealedMedia
          : undefined;
        const opened = imageItems.flatMap((item, i) =>
          i === index || revealed?.[item.mediaId] ? [i] : [],
        );
        thumbHostsRef.current.opened = opened;
        galleryRef.current?.open(
          opened.map((i) => galleryImages[i]),
          opened.indexOf(index),
          rect,
        );
      },
      [galleryImages, imageIndexByMediaId, imageItems, sensitive, postId],
    );

    // Stable per-media press handler keyed by mediaId so PostAttachmentMedia's
    // React.memo can skip a cell when the row re-renders without its media changing.
    // The factory (and its cache) is rebuilt only when the underlying handlers
    // change — i.e. when the media set changes — so handlers never go stale.
    const pressHandlerByMedia = useMemo(() => {
      const cache = new Map<string, (rect?: MeasuredRect) => void>();
      return (mediaId: string, kind: 'video' | 'image'): ((rect?: MeasuredRect) => void) => {
        const existing = cache.get(mediaId);
        if (existing) return existing;
        const handler: (rect?: MeasuredRect) => void =
          kind === 'video'
            ? () => handleVideoPress(mediaId)
            : (rect?: MeasuredRect) => handleImagePress(mediaId, rect);
        cache.set(mediaId, handler);
        return handler;
      };
    }, [handleVideoPress, handleImagePress]);

    const startX = useRef<number | null>(null);
    const startY = useRef<number | null>(null);
    const scrollViewRef = useRef<ScrollViewInstance | null>(null);

    const onTouchStart = (e: GestureResponderEvent) => {
      const t = e.nativeEvent.touches && e.nativeEvent.touches[0];
      if (t) {
        startX.current = t.pageX;
        startY.current = t.pageY;
      }
    };

    const onMoveShouldSetResponderCapture = (e: GestureResponderEvent) => {
      const t = e.nativeEvent.touches && e.nativeEvent.touches[0];
      if (!t || startX.current === null || startY.current === null) return false;
      const dx = Math.abs(t.pageX - startX.current);
      const dy = Math.abs(t.pageY - startY.current);
      return dx > dy && dx > 5;
    };

    useEffect(() => {
      if (Platform.OS !== 'web' || items.length < 2) return;
      const scrollView = scrollViewRef.current as unknown as {
        getScrollableNode?: () => unknown;
        _node?: unknown;
      } | null;
      const node = scrollView?.getScrollableNode?.() ?? scrollView?._node ?? scrollViewRef.current;
      if (!node || typeof (node as Partial<HTMLElement>).addEventListener !== 'function') return;
      const element = node as unknown as HTMLElement;

      const canDrag = () => element.scrollWidth > element.clientWidth;
      const updateCursor = () => {
        element.style.cursor = canDrag() ? 'grab' : '';
      };

      let isDragging = false;
      let suppressPointerClick = false;
      let startXPos = 0;
      let startScrollLeft = 0;

      const handleMouseDown = (event: MouseEvent) => {
        if (event.button !== 0 || !canDrag()) return;
        isDragging = true;
        suppressPointerClick = false;
        // Prevent text selection without cancelling the eventual click. Images
        // also need dragstart cancelled: their native drag takes over mousemove.
        event.preventDefault();
        startXPos = event.pageX;
        startScrollLeft = element.scrollLeft;
        element.style.userSelect = 'none';
        element.style.cursor = 'grabbing';
        window.addEventListener('blur', cancelDragging);
        window.addEventListener('mouseup', stopDragging);
        window.addEventListener('mousemove', handleMouseMove);
      };

      const stopDragging = () => {
        if (!isDragging) return;
        isDragging = false;
        window.removeEventListener('blur', cancelDragging);
        window.removeEventListener('mouseup', stopDragging);
        window.removeEventListener('mousemove', handleMouseMove);
        element.style.removeProperty('user-select');
        updateCursor();
      };

      const cancelDragging = () => {
        if (!isDragging) return;
        // A release after losing focus can still dispatch a click, even when
        // the pointer never crossed the drag threshold. Cancel that tap too.
        suppressPointerClick = true;
        stopDragging();
      };

      const handleMouseMove = (event: MouseEvent) => {
        if (!isDragging) return;
        event.preventDefault();
        const x = event.pageX;
        const walk = x - startXPos;
        if (!suppressPointerClick && Math.abs(walk) <= 5) return;
        suppressPointerClick = true;
        element.scrollLeft = startScrollLeft - walk;
      };

      const preventNativeDrag = (event: DragEvent) => event.preventDefault();
      const handleClickCapture = (event: MouseEvent) => {
        if (!suppressPointerClick || event.detail === 0) return;
        // Stop React Native Web's Pressable (and the parent post) from treating
        // a dragged or cancelled press as a tap. Keyboard clicks still work.
        event.preventDefault();
        event.stopPropagation();
        suppressPointerClick = false;
      };

      updateCursor();
      element.addEventListener('pointerenter', updateCursor);
      element.addEventListener('mousedown', handleMouseDown);
      element.addEventListener('dragstart', preventNativeDrag);
      element.addEventListener('click', handleClickCapture, true);

      return () => {
        element.removeEventListener('pointerenter', updateCursor);
        element.removeEventListener('mousedown', handleMouseDown);
        element.removeEventListener('dragstart', preventNativeDrag);
        element.removeEventListener('click', handleClickCapture, true);
        stopDragging();
        element.style.removeProperty('cursor');
      };
      // The carousel is remounted for every post (it is keyed by `postId`), so
      // the drag handlers rebind to the new scroll node.
    }, [items.length, postId]);

    if (items.length === 0 && !showNested) return null;

    const gutterStyle = leftOffset ? { paddingLeft: Math.abs(leftOffset) } : null;

    // Widths are layout's job, never JS's. An item alone in the row is laid out in
    // a plain View and fills it (`width: '100%'`), so the first frame is already
    // the final one — there is no measurement to wait for, and nothing to reflow
    // when it arrives. Only a row of several items scrolls, and its cells have
    // fixed sizes.
    // Every key carries the post. A feed cell is recycled — this component is
    // handed another post — and an attachment keyed by position alone kept its
    // state across that: an external player started on one post was already
    // playing on the next, without that post's press or consent.
    const renderItem = (item: AttachmentItem, idx: number): React.ReactNode => {
      if (item.type === 'article') {
        return (
          <PostAttachmentArticle
            key={`article-${postId ?? ''}-${idx}`}
            title={article?.title?.trim()}
            body={article?.body?.trim()}
            onPress={onArticlePress || undefined}
            className={isSingleItem ? 'w-full' : `w-[200px] ${rowCellClass}`}
          />
        );
      }
      if (item.type === 'event') {
        return (
          <PostAttachmentEvent
            key={`event-${postId ?? ''}-${idx}`}
            name={event?.name || ''}
            date={event?.date || ''}
            location={event?.location}
            onPress={
              postId && !homiioCase
                ? () => router.push(`/events/${encodeURIComponent(postId)}`)
                : onEventPress || undefined
            }
            style={cardCellStyle(240)}
          />
        );
      }
      if (item.type === 'room') {
        return (
          <PostAttachmentRoom
            key={`room-${postId ?? ''}-${idx}`}
            roomId={room?.roomId || ''}
            title={room?.title || ''}
            status={room?.status}
            topic={room?.topic}
            host={room?.host}
            onPress={onRoomPress || undefined}
            style={isSingleItem ? undefined : cardCellStyle(260)}
          />
        );
      }
      if (item.type === 'homiioCase') {
        return homiioCase
          ? toElement(
              HomiioCaseCard({
                caseId: homiioCase.caseId,
                postId,
                width: isSingleItem ? '100%' : 340,
                height: rowHeight,
              }),
              `homiio-${postId ?? ''}-${idx}`,
            )
          : null;
      }

      if (item.type === 'vibbrEvent') {
        return vibbrEvent
          ? toElement(
              VibbrEventCard({
                eventId: vibbrEvent.eventId,
                postId,
                width: isSingleItem ? '100%' : 340,
                height: rowHeight,
              }),
              `vibbr-${postId ?? ''}-${idx}`,
            )
          : null;
      }

      if (item.type === 'podcast') {
        if (!podcast) return null;
        return toElement(
          PostPodcastAttachment({
            podcast,
            postId,
            width: isSingleItem ? '100%' : 340,
            height: rowHeight,
          }),
          `podcast-${postId ?? ''}-${idx}`,
        );
      }
      if (item.type === 'link') {
        // Only the first embeddable link (and not one the viewer hid for that
        // provider) becomes the inline external player — the post's primary
        // media. Every other link stays a static preview card.
        // Beside other items the player would break the one-height rule, so it
        // is a player only when it is the row's only item.
        if (idx === primaryEmbedIndex && isSingleItem && !sensitive) {
          return (
            <PostAttachmentExternalEmbed
              key={`embed-${postId ?? ''}-${item.url}`}
              url={item.url}
              title={item.title}
              description={item.description}
              image={item.image}
              siteName={item.siteName}
              author={item.author}
              postId={postId}
            />
          );
        }
        return (
          <PostAttachmentLink
            key={`link-${postId ?? ''}-${idx}`}
            url={item.url}
            title={item.title}
            description={item.description}
            image={sensitive ? undefined : item.image}
            siteName={item.siteName}
            author={item.author}
            coverFill={!isSingleItem}
            style={cardCellStyle(280)}
            postId={postId}
          />
        );
      }
      if (item.type === 'commerce') {
        return (
          <CommerceCard
            key={item.referenceId}
            referenceId={item.referenceId}
            postId={postId}
            height={rowHeight}
            className={isSingleItem ? 'w-full' : `w-[280px] ${rowCellClass}`}
          />
        );
      }
      if (item.type === 'job') {
        if (!job) return null;
        return (
          <JobCard
            key={`job-${postId ?? ''}-${idx}`}
            job={job}
            className={isSingleItem ? 'w-full' : `w-[280px] ${rowCellClass}`}
          />
        );
      }
      if (item.type === 'poll') {
        return (
          <PostAttachmentPoll
            key={`poll-${postId ?? ''}-${idx}`}
            pollId={pollId}
            pollData={pollData ?? undefined}
            className={isSingleItem ? 'w-full' : `w-[280px] ${rowCellClass}`}
          />
        );
      }
      if (item.type === 'gif') {
        // Native gif = inline looping muted video; no reels routing, no lightbox.
        return (
          <PostAttachmentMedia
            key={`gif-${postId ?? ''}-${item.mediaId ?? idx}`}
            type="gif"
            src={item.src}
            mediaId={item.mediaId}
            postId={postId}
            width={item.width}
            height={item.height}
            aspectRatio={item.aspectRatio}
            hasSingleMedia={hasSingleMedia}
            tallRow={isTallRow}
            sensitive={sensitive}
          />
        );
      }
      if (item.type === 'video' || item.type === 'image') {
        const mediaId = item.mediaId;
        // Images register their host node at their images-only subset index so
        // the gallery's close fly-back can target the currently-viewed thumb.
        const imageIndex = item.type === 'image' ? imageIndexByMediaId.get(mediaId) : undefined;
        return (
          <PostAttachmentMedia
            key={`${item.type}-${postId ?? ''}-${mediaId ?? idx}`}
            type={item.type}
            src={item.src}
            fallbackSrc={item.type === 'video' ? item.fallbackSrc : undefined}
            alt={item.type === 'image' ? item.alt : undefined}
            mediaId={mediaId}
            poster={item.type === 'video' ? item.poster : undefined}
            width={item.width}
            height={item.height}
            aspectRatio={item.aspectRatio}
            durationSec={item.type === 'video' ? item.durationSec : undefined}
            postId={postId}
            onPress={pressHandlerByMedia(mediaId, item.type)}
            registerHost={imageIndex !== undefined ? registerThumbHost(imageIndex) : undefined}
            hasSingleMedia={hasSingleMedia}
            tallRow={isTallRow}
            sensitive={sensitive}
          />
        );
      }
      return null;
    };

    return (
      <View style={style}>
        {items.length === 1 && (
          // Claims the touch that no child did, as the carousel's ScrollView did, so
          // a tap on an attachment's padding never falls through to open the post.
          <View className="pr-3" style={gutterStyle} onStartShouldSetResponder={() => true}>
            {renderItem(items[0], 0)}
          </View>
        )}
        {items.length > 1 && (
          <ScrollView
            // A recycled cell hands this row another post; keyed by the post, the
            // carousel starts at its beginning instead of where the reader left
            // the previous post's.
            key={postId}
            ref={scrollViewRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            nestedScrollEnabled={true}
            directionalLockEnabled={true}
            onTouchStart={onTouchStart}
            onMoveShouldSetResponderCapture={onMoveShouldSetResponderCapture}
            onStartShouldSetResponderCapture={() => true}
            onStartShouldSetResponder={() => true}
            contentContainerStyle={[styles.scroller, gutterStyle]}
          >
            {items.map(renderItem)}
          </ScrollView>
        )}
        {showNested && nestedPost && renderNestedPost && (
          <View className={items.length > 0 ? 'pr-3 mt-2' : 'pr-3'} style={gutterStyle}>
            <PostAttachmentNested
              nestedPost={nestedPost}
              nestingDepth={nestingDepth}
              renderPost={renderNestedPost}
              openPostEngagement={openPostEngagement}
            />
          </View>
        )}
        {/* Mounted on the first tap, not with the row: the viewer is ~100 hook
        slots a fling would otherwise pay per image row (#1103). */}
        {galleryImages.length > 0 && (
          <LazyZoomableGallery
            ref={galleryRef}
            measureThumb={measureThumb}
            cornerRadius={MEDIA_CARD_RADIUS}
            indicatorVariant="dots"
          />
        )}
      </View>
    );
  },
  (prevProps, nextProps) => {
    if (!areClarityDocumentsEqual(prevProps.documents, nextProps.documents)) return false;
    if (prevProps.quotedUrls !== nextProps.quotedUrls) return false;
    return (
      prevProps.media === nextProps.media &&
      prevProps.attachments === nextProps.attachments &&
      prevProps.nestedPost === nextProps.nestedPost &&
      prevProps.renderNestedPost === nextProps.renderNestedPost &&
      prevProps.openPostEngagement === nextProps.openPostEngagement &&
      prevProps.leftOffset === nextProps.leftOffset &&
      prevProps.pollId === nextProps.pollId &&
      prevProps.pollData === nextProps.pollData &&
      prevProps.nestingDepth === nextProps.nestingDepth &&
      prevProps.postId === nextProps.postId &&
      prevProps.article === nextProps.article &&
      prevProps.onArticlePress === nextProps.onArticlePress &&
      prevProps.event === nextProps.event &&
      prevProps.onEventPress === nextProps.onEventPress &&
      prevProps.room === nextProps.room &&
      prevProps.onRoomPress === nextProps.onRoomPress &&
      prevProps.homiioCase?.caseId === nextProps.homiioCase?.caseId &&
      prevProps.vibbrEvent?.eventId === nextProps.vibbrEvent?.eventId &&
      prevProps.podcast === nextProps.podcast &&
      prevProps.job === nextProps.job &&
      prevProps.text === nextProps.text &&
      prevProps.location === nextProps.location &&
      prevProps.sensitive === nextProps.sensitive
    );
  },
);

PostAttachmentsRow.displayName = 'PostAttachmentsRow';

const styles = StyleSheet.create({
  scroller: {
    paddingRight: 12,
    gap: 12,
  },
});

export default PostAttachmentsRow;
