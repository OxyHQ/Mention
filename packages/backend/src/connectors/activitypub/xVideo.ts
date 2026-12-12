import { safeFetch } from '@oxy.so/core/server';
import type { MediaItem } from '@mention/shared-types';
import { z } from 'zod';
import { MEDIA_CACHE_MAX_VIDEO_BYTES } from '../../services/media/mediaCache/constants';
import { mergeMediaItem, patchFromApAttachment } from '../../services/media/MediaMetadataService';
import { USER_AGENT } from './constants';
import { bridgedTweetId, FXTWITTER_STATUS_API } from './xFullText';
import { getJson } from './xTimeline';

/**
 * AN X VIDEO AS X DESCRIBES IT: ITS SIZE, ITS LENGTH, AND A FILE MENTION CAN COPY.
 *
 * The bridge (bird.makeup) attaches a tweet's video as a bare Document: the MP4
 * of X's highest bitrate, with no width, height or duration. A four-minute 4K
 * video is then 631 MB, more than a copy into Oxy takes
 * (`MEDIA_CACHE_MAX_VIDEO_BYTES`), so it never became a file of ours and the
 * post had no shape or length.
 *
 * X lists every rendition of a video with its bitrate, and FxTwitter's status
 * endpoint (the one `xFullText.ts` asks) serves that list with the video's size
 * and duration. A bridged tweet's video is stored as the best rendition whose
 * file fits the copy, with X's dimensions and duration; Oxy then probes the
 * copy and makes its ladder and its poster, as for a video written here.
 *
 * Only the media of the bridge's own Note is touched, matched to X's list by
 * the file's address: the post is still the bridge's Note.
 */

const TWIMG_VIDEO_HOST = 'video.twimg.com';

/** The size X writes in a rendition's address (`/vid/avc1/1280x720/…mp4`). */
const RENDITION_SIZE = /\/(\d{2,5})x(\d{2,5})\//;

const HEAD_TIMEOUT_MS = 10_000;

/** One MP4 rendition of an X video. */
export interface XRendition {
  url: string;
  /** Bits per second, as X lists it. */
  bitrate: number;
}

/** A video of a tweet, as X lists it. */
export interface XVideo {
  width?: number;
  height?: number;
  durationSec?: number;
  /** Its MP4 renditions, highest bitrate first. */
  renditions: XRendition[];
}

const videoSchema = z
  .object({
    url: z.string(),
    width: z.number().optional(),
    height: z.number().optional(),
    duration: z.number().optional(),
    variants: z
      .array(
        z
          .object({
            url: z.string(),
            bitrate: z.number().optional(),
            content_type: z.string().optional(),
          })
          .loose(),
      )
      .optional(),
  })
  .loose();

const statusSchema = z
  .object({
    code: z.literal(200),
    tweet: z
      .object({
        media: z
          .object({ videos: z.array(videoSchema).optional() })
          .loose()
          .nullish(),
      })
      .loose(),
  })
  .loose();

/** Whether `url` is a video file on X's video host. */
export function isXVideoUrl(url: string): boolean {
  try {
    return new URL(url).hostname === TWIMG_VIDEO_HOST;
  } catch {
    return false;
  }
}

/** The address without its query: the bridge drops X's `?tag=` from the one it attaches. */
function fileAddress(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return undefined;
  }
}

function sameFile(a: string, b: string): boolean {
  const file = fileAddress(a);
  return file !== undefined && file === fileAddress(b);
}

/** The width and height X writes in a rendition's address, when it does. */
export function renditionSize(url: string): { width: number; height: number } | undefined {
  const match = RENDITION_SIZE.exec(fileAddress(url) ?? '');
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

/** The videos of tweet `tweetId` as FxTwitter lists them, or undefined when it did not answer. */
export async function fetchXVideos(tweetId: string): Promise<XVideo[] | undefined> {
  const parsed = statusSchema.safeParse(await getJson(`${FXTWITTER_STATUS_API}/${tweetId}`));
  if (!parsed.success) return undefined;
  return (parsed.data.tweet.media?.videos ?? []).map((video) => ({
    width: video.width,
    height: video.height,
    durationSec: video.duration,
    renditions: (video.variants ?? [])
      .filter(
        (variant) =>
          (variant.content_type ?? '').toLowerCase() === 'video/mp4' &&
          (variant.bitrate ?? 0) > 0 &&
          isXVideoUrl(variant.url),
      )
      .map((variant) => ({ url: variant.url, bitrate: variant.bitrate ?? 0 }))
      .sort((a, b) => b.bitrate - a.bitrate),
  }));
}

/** The video of `videos` that `url` is a rendition of. */
export function xVideoOf(url: string, videos: readonly XVideo[]): XVideo | undefined {
  return videos.find((video) => video.renditions.some((rendition) => sameFile(rendition.url, url)));
}

/** A file's byte length, from a HEAD request; undefined when it cannot be learned. */
export async function remoteFileLength(url: string): Promise<number | undefined> {
  try {
    const { response, status } = await safeFetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(HEAD_TIMEOUT_MS),
      headersTimeoutMs: HEAD_TIMEOUT_MS,
    });
    response.destroy();
    const length = Number(response.headers['content-length']);
    return status >= 200 && status < 300 && Number.isFinite(length) && length > 0
      ? length
      : undefined;
  } catch {
    return undefined;
  }
}

export type FileLength = (url: string) => Promise<number | undefined>;

/**
 * The best rendition of `video` whose file fits `maxBytes`: the highest bitrate
 * that fits, else the smallest (it still plays through the media proxy). X's
 * bitrate over the duration bounds a file from above (the 4K file above:
 * 751 MB estimated, 631 MB served), so a rendition that fits by it is taken
 * without a request; only one that may not fit is measured.
 */
export async function fittingRendition(
  video: XVideo,
  maxBytes: number,
  lengthOf: FileLength = remoteFileLength,
): Promise<XRendition | undefined> {
  for (const rendition of video.renditions) {
    const estimate =
      video.durationSec && video.durationSec > 0
        ? (rendition.bitrate * video.durationSec) / 8
        : Number.POSITIVE_INFINITY;
    if (estimate <= maxBytes) return rendition;
    const length = await lengthOf(rendition.url);
    if (length !== undefined && length <= maxBytes) return rendition;
  }
  return video.renditions.at(-1);
}

/** `item` stored as `rendition` of `video`: its address, X's size for it, and the duration. */
function asRendition(item: MediaItem, video: XVideo, url: string): MediaItem {
  const size =
    renditionSize(url) ??
    (video.width && video.height ? { width: video.width, height: video.height } : undefined);
  const patch = patchFromApAttachment({ ...size, duration: video.durationSec });
  return mergeMediaItem({ ...item, id: url }, patch);
}

export interface BridgedXMedia {
  media: MediaItem[];
  attachments: Array<{ type: 'media'; id: string; mediaType: 'image' | 'video' }>;
}

/**
 * A bridged tweet's media with each X video as {@link fittingRendition} of it,
 * carrying X's dimensions and duration. Without an answer from FxTwitter a
 * video keeps the bridge's file and takes the size X writes in its address.
 * Any other Note, or a tweet with no video, is returned as it is, unasked.
 */
export async function withBridgedXVideos(
  noteId: unknown,
  extracted: BridgedXMedia,
  options: { maxBytes?: number; lengthOf?: FileLength } = {},
): Promise<BridgedXMedia> {
  const tweetId = bridgedTweetId(noteId);
  const isXVideo = (item: MediaItem) => item.type === 'video' && isXVideoUrl(item.id);
  if (!tweetId || !extracted.media.some(isXVideo)) return extracted;

  const videos = await fetchXVideos(tweetId);
  const renamed = new Map<string, string>();
  const media: MediaItem[] = [];
  for (const item of extracted.media) {
    if (!isXVideo(item)) {
      media.push(item);
      continue;
    }
    const video = videos ? xVideoOf(item.id, videos) : undefined;
    if (!video) {
      const size = renditionSize(item.id);
      media.push(size ? mergeMediaItem(item, patchFromApAttachment(size)) : item);
      continue;
    }
    const rendition = await fittingRendition(
      video,
      options.maxBytes ?? MEDIA_CACHE_MAX_VIDEO_BYTES,
      options.lengthOf,
    );
    const url = rendition && !sameFile(rendition.url, item.id) ? rendition.url : item.id;
    if (url !== item.id) renamed.set(item.id, url);
    media.push(asRendition(item, video, url));
  }
  return {
    media,
    attachments: extracted.attachments.map((attachment) => {
      const id = renamed.get(attachment.id);
      return id ? { ...attachment, id } : attachment;
    }),
  };
}

/**
 * For a stored X video too large to copy: the address of its best rendition
 * that fits, when it is another file. Undefined for anything that is not a
 * bridged tweet's X video, or when FxTwitter does not answer.
 */
export async function fittingBridgedXVideo(
  noteId: unknown,
  url: string,
  options: { maxBytes?: number; lengthOf?: FileLength } = {},
): Promise<string | undefined> {
  const tweetId = bridgedTweetId(noteId);
  if (!tweetId || !isXVideoUrl(url)) return undefined;
  const videos = await fetchXVideos(tweetId);
  const video = videos ? xVideoOf(url, videos) : undefined;
  if (!video) return undefined;
  const rendition = await fittingRendition(
    video,
    options.maxBytes ?? MEDIA_CACHE_MAX_VIDEO_BYTES,
    options.lengthOf,
  );
  return rendition && !sameFile(rendition.url, url) ? rendition.url : undefined;
}
