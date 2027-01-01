import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import type { VideoTrackSelection } from '@oxy.so/bloom/video-controls';
import { Storage } from '@/utils/storage';
import type { WatchMedia } from './watchMedia';

// The previous web player wrote {lang} under this key. Only an explicit choice
// updates it. Decoder IDs and playlist indices belong to one source.
const AUDIO_CHOICE = 'bloom.video.audio';

interface AudioOption {
  id: string;
  label: string;
  language?: string;
  description?: boolean;
}

export interface AudioTracks extends VideoTrackSelection {
  options: readonly AudioOption[];
}

function language(value: unknown) {
  if (typeof value !== 'string') return;
  const tag = value.trim().replace(/_/g, '-').toLowerCase();
  if (/^[a-z]{2,3}(-[a-z0-9]{1,8})*$/.test(tag) && !/^(und|zxx)(-|$)/.test(tag)) return tag;
}

// Expo does not expose the HLS description flag on every platform. When the
// catalog lists both tracks under one language, only choose a known spoken
// rendition automatically. The viewer can still choose any track manually.
function regularTracks(options: readonly AudioOption[], film?: WatchMedia['filmAudio']) {
  return options.filter((option) => {
    if (option.description) return false;
    if (!film) return true;
    const tag = language(option.language);
    const same = film.tracks.filter((track) => language(track.language) === tag);
    if (!same.some((track) => track.kind === 'audio-description')) return true;
    const named = same.find((track) => track.label === option.label);
    return !!named && named.kind !== 'audio-description';
  });
}

/** Prefer a full match, then the base language, then a regional variant. */
function preferredTrack(tracks: readonly AudioOption[], wanted: string) {
  const primary = wanted.split('-')[0];
  return (
    tracks.find((track) => language(track.language) === wanted) ??
    tracks.find((track) => language(track.language) === primary) ??
    tracks.find((track) => language(track.language)?.startsWith(`${primary}-`))
  );
}

export function useWatchAudio(
  owner: object,
  tracks?: AudioTracks,
  film?: WatchMedia['filmAudio'],
): VideoTrackSelection | undefined {
  const settled = useRef<object | null>(null);
  const restore = useEffectEvent((saved: unknown, preference?: WatchMedia['filmAudio']) => {
    if (!tracks || settled.current === owner) return;
    const regular = regularTracks(tracks.options, preference);
    const tag = language(saved);
    let match = tag ? preferredTrack(regular, tag) : undefined;
    if (!match && preference && regular.length > 1) {
      for (const wanted of preference.languages) {
        const lang = language(wanted);
        if (lang) match = preferredTrack(regular, lang);
        if (match) break;
      }
    }
    if (!match) return;
    settled.current = owner;
    if (tracks.selected !== match.id) tracks.onChange(match.id);
  });
  // A playlist can arrive after the player, one rendition at a time.
  const count = tracks?.options.length ?? 0;
  useEffect(() => {
    if (count < 2 || settled.current === owner) return;
    let active = true;
    void Storage.get<{ lang?: unknown }>(AUDIO_CHOICE).then((choice) => {
      if (active) restore(choice?.lang, film);
    });
    return () => {
      active = false;
    };
  }, [owner, count, film]);

  return useMemo(() => {
    if (!tracks) return;
    return {
      options: tracks.options,
      selected: tracks.selected,
      onChange(id: string | null) {
        const option = tracks.options.find((track) => track.id === id);
        if (!option) return;
        settled.current = owner;
        tracks.onChange(option.id);
        const lang = language(option.language);
        if (lang) void Storage.set(AUDIO_CHOICE, { lang });
      },
    };
  }, [owner, tracks]);
}
