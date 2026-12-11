/**
 * What kind of video a media item is, from the facts the backend stores about it
 * (its size, duration, byte size, MIME type): never measured after it loads.
 *
 * Two questions, each answered ONCE here:
 *
 * - **Where a tap opens it** ({@link isClipsVideo}): a tall video opens in Clips
 *   (`/clips/<id>`), anything else, square included, opens in Watch
 *   (`/watch/<id>`). The app's Bloom twin (`lib/Core/VideoKind.bloom`) reads the
 *   same {@link CLIPS_MIN_HEIGHT_TO_WIDTH}, generated into `MentionTypes`.
 * - **Whether it is a real video or a GIF in a video's clothes**
 *   ({@link isGifLikeMedia}): a GIF-like video is never recommended (Videos feed,
 *   Clips, Watch's suggestions) and plays inline in a post like a GIF: muted,
 *   looping, its tap opening neither Watch nor Clips. The backend decides and says
 *   so on the wire (`MediaItem.gifLike`), so the app holds no copy of the rule; the
 *   ranking's SQL twin is `gifLikeVideoExclusionSql` (`utils/feedQueryBuilder.ts`).
 */

import type { MediaItem } from './post';

/**
 * A video this tall for its width (height ÷ width) or taller opens in Clips:
 * 4:5 (1.25), 3:4 (1.33) and 9:16 (1.78) do; 1:1, 4:3 and 16:9 open in Watch.
 *
 * 1.1 because it is the line Oxy draws when it labels a file `portrait`
 * (`fileMediaMetadata.ts` in oxy) and the one the ActivityPub ingest draws
 * (`patchFromApAttachment`): the Clips feed asks for `orientation = portrait`, so
 * every video it lists opens in Clips, and every video a tap opens in Clips is one
 * the Clips feed can list. A different line would leave a band of videos the Clips
 * feed shows but a tap opens in Watch.
 */
export const CLIPS_MIN_HEIGHT_TO_WIDTH = 1.1;

/**
 * A video shorter than this many seconds is GIF-like: a loop, a reaction, a
 * converted GIF. The Videos feed's own floor (`MtnConfig.videosFeed.minDurationSec`)
 * is higher; this one holds whatever floor a request asks for.
 */
export const GIF_LIKE_MAX_DURATION_SEC = 10;

/**
 * A video whose longest side is at most this many pixels is GIF-like: GIF
 * converters and stickers make them that small; no camera does.
 */
export const GIF_LIKE_MAX_EDGE_PX = 320;

/**
 * A video whose average bitrate (its file's bits over its duration) is under this
 * many bits per second is GIF-like. A soundtrack alone takes more (AAC is rarely
 * under 64 kb/s), so a file this thin carries a few frames and no sound.
 */
export const GIF_LIKE_MAX_BITRATE_BPS = 48_000;

/** The stored facts {@link isGifLikeMedia} and {@link isClipsVideo} read. */
export type VideoKindFacts = Pick<
  MediaItem,
  'type' | 'width' | 'height' | 'aspectRatio' | 'orientation' | 'durationSec' | 'sizeBytes' | 'mime'
> & {
  /**
   * Whether the file has an audio track, when known. Oxy's probe sees it
   * (`audioCodec`) but does not report it to Mention yet, so it is absent today
   * and the rule abstains; `false` makes the video GIF-like.
   */
  hasAudio?: boolean;
};

function positive(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * A video's height over its width: from its stored ratio (width ÷ height), else
 * its width and height; `undefined` when neither is known.
 */
export function videoHeightToWidth(item: VideoKindFacts): number | undefined {
  if (positive(item.aspectRatio)) return 1 / item.aspectRatio;
  if (positive(item.width) && positive(item.height)) return item.height / item.width;
  return undefined;
}

/**
 * Whether a tap on this video opens Clips (`true`) or Watch (`false`): at least
 * {@link CLIPS_MIN_HEIGHT_TO_WIDTH} as tall as it is wide. With no size known, its
 * stored label decides (`landscape` and `square` open in Watch), and with no label
 * either it opens in Clips, where a video of any shape plays letterboxed (the
 * original app opened every feed video there).
 */
export function isClipsVideo(item: VideoKindFacts): boolean {
  const ratio = videoHeightToWidth(item);
  if (ratio !== undefined) return ratio >= CLIPS_MIN_HEIGHT_TO_WIDTH;
  return item.orientation !== 'landscape' && item.orientation !== 'square';
}

/**
 * Whether this media item is a GIF-like video: one the recommendation surfaces
 * leave out and a post plays inline like a GIF. True for a GIF itself, and for a
 * video that is any of:
 *
 * - an animated image the pipeline turned into a video (an `image/*` MIME type);
 * - known to have no audio track;
 * - shorter than {@link GIF_LIKE_MAX_DURATION_SEC};
 * - at most {@link GIF_LIKE_MAX_EDGE_PX} on its longest side;
 * - under {@link GIF_LIKE_MAX_BITRATE_BPS} on average.
 *
 * Each signal abstains when its fact is unknown: a video still being probed is a
 * video until the probe says otherwise.
 */
export function isGifLikeMedia(item: VideoKindFacts): boolean {
  if (item.type === 'gif') return true;
  if (item.type !== 'video') return false;
  if (typeof item.mime === 'string' && item.mime.trim().toLowerCase().startsWith('image/')) {
    return true;
  }
  if (item.hasAudio === false) return true;
  if (positive(item.durationSec) && item.durationSec < GIF_LIKE_MAX_DURATION_SEC) return true;
  if (
    positive(item.width) &&
    positive(item.height) &&
    Math.max(item.width, item.height) <= GIF_LIKE_MAX_EDGE_PX
  ) {
    return true;
  }
  if (
    positive(item.sizeBytes) &&
    positive(item.durationSec) &&
    (item.sizeBytes * 8) / item.durationSec < GIF_LIKE_MAX_BITRATE_BPS
  ) {
    return true;
  }
  return false;
}
