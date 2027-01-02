import type { VideoChapter, VideoSkipRange } from '@oxy.so/bloom/video-controls';
import type { CatalogFilmDetail, FilmAudioTrack } from '@mention/shared-types/film';
import type { VideoPreview } from './watchVideo';

export interface WatchCaption {
  language: string;
  label: string;
  url: string;
}
export interface WatchMedia {
  filmAudio?: {
    languages: readonly string[];
    tracks: readonly Pick<FilmAudioTrack, 'language' | 'label' | 'kind'>[];
  };
  clock?: WatchClock;
  queue?: { list: string; shuffle?: boolean };
  history?: {
    postId: string;
    mediaIndex: number;
    viewerId: string;
    duration?: number;
    resume?: number;
  };
  queueKey?: string;
  chapters?: readonly VideoChapter[];
  captions?: readonly WatchCaption[];
  skipRanges?: readonly VideoSkipRange[];
}

/** A route-local clock for Share and Transcript. Decoder ticks never render
 * the details panel. Only the availability of seeking needs a subscription. */
export function createWatchClock(mediaIndex: number) {
  let elapsed = 0;
  let target: { duration: number; seek: (seconds: number) => void } | undefined;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    mediaIndex,
    update(seconds: number) {
      elapsed = Number.isFinite(seconds) && seconds >= 1 ? Math.floor(seconds) : 0;
    },
    read: () => elapsed,
    duration: () => target?.duration ?? 0,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    bindSeek(duration: number, seek: (seconds: number) => void) {
      const owner = { duration, seek };
      target = owner;
      notify();
      return () => {
        if (target !== owner) return;
        target = undefined;
        notify();
      };
    },
    seek(seconds: number) {
      if (target && Number.isFinite(seconds) && seconds >= 0 && seconds < target.duration)
        target.seek(seconds);
    },
  };
}

export type WatchClock = ReturnType<typeof createWatchClock>;

/** Chapters follow the same timestamp rules as the previous Watch description. */
export function watchChapters(text?: string, duration?: number): VideoChapter[] {
  if (!text) return [];
  const chapters: VideoChapter[] = [];
  const line =
    /^[[(]?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?!\d)[\])]?[\t ]*(?:[-–—:|·.][\t ]*)?(\S.*)$/;
  for (const row of text.split('\n')) {
    const found = line.exec(row.trim());
    if (!found) continue;
    const [, h, m, s, title] = found;
    if (Number(s) >= 60 || (h !== undefined && Number(m) >= 60)) continue;
    const start = Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s);
    const previous = chapters.at(-1);
    if (previous ? start - previous.start < 10 : start !== 0) return [];
    chapters.push({ start, title });
  }
  const last = chapters.at(-1);
  if (chapters.length < 3 || !last || (duration && duration > 0 && duration - last.start < 10))
    return [];
  return chapters;
}

function postItem(post: VideoPreview['post'], mediaIndex: number) {
  return (post.content.media ?? post.attachments.media)?.[mediaIndex];
}

export function postDuration(post: VideoPreview['post'], mediaIndex: number) {
  return postItem(post, mediaIndex)?.durationSec;
}

export function postCaptions(post: VideoPreview['post'], mediaIndex: number) {
  const item = postItem(post, mediaIndex);
  return item?.captions?.flatMap((track) =>
    track.url ? [{ url: track.url, language: track.lang, label: track.label }] : [],
  );
}

export function postMedia(video: VideoPreview, queueKey?: string): WatchMedia {
  const { post, mediaIndex, duration } = video;
  return {
    queueKey,
    chapters: watchChapters(post.content.text, duration),
    captions: postCaptions(post, mediaIndex),
  };
}
export function filmMedia(
  film: CatalogFilmDetail,
  label: string,
  languages: readonly string[],
): WatchMedia {
  return {
    filmAudio: film.audioTracks?.length ? { languages, tracks: film.audioTracks } : undefined,
    captions: film.subtitles,
    skipRanges: film.intro
      ? [{ start: film.intro.startSec, end: film.intro.endSec, label }]
      : undefined,
  };
}

/** Keep only the highest bitrate variant at each resolution, preserving decoder IDs. */
export function qualityRows(tracks: readonly { height: number; bitrate?: number | null }[]) {
  const best = new Map<number, number>();
  tracks.forEach(({ height, bitrate }, index) => {
    if (!Number.isFinite(height) || height <= 0) return;
    const active = best.get(height);
    if (active === undefined || (tracks[active].bitrate ?? 0) < (bitrate ?? 0))
      best.set(height, index);
  });
  return [...best.entries()]
    .sort(([a], [b]) => b - a)
    .map(([height, index]) => ({ id: String(index), height, label: `${height}p` }));
}
