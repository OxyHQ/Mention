import { useCallback, useMemo, useState } from 'react';
import { useEventListener } from 'expo';
import type { VideoControlsProps, VideoTrackSelection } from '@oxy.so/bloom/video-controls';
import type { PlaybackControls } from '@/components/common/VideoPlayer';
import { setVideoPlayerSetting } from '@/lib/videoPlayerSettings';
import { qualityRows, type WatchMedia } from './watchMedia';
import { useWatchAudio } from './useWatchAudio';

export type WatchTracks = Pick<
  VideoControlsProps,
  'quality' | 'audio' | 'captions' | 'videoHeight'
>;

function choices<T extends { id?: string; language: string; label: string; name?: string }>(
  tracks: readonly T[],
  active: T | null,
  select: (track: T | null) => void,
) {
  if (!tracks.length) return;
  const id = (track: T) => track.id || [track.language, track.name, track.label].join(':');
  return {
    options: tracks.map((track) => ({
      id: id(track),
      label: track.name || track.label || track.language,
      language: track.language,
    })),
    selected: active ? id(active) : null,
    onChange: (key: string | null) => {
      const track = tracks.find((item) => id(item) === key);
      if (!key || track) select(track ?? null);
    },
  };
}

// Only these reads cross the native bridge. Keep the result until the
// decoder signals a track change or the view gets a different player.
function readTracks(player: PlaybackControls['player']) {
  const variants = player.availableVideoTracks ?? [];
  const options = qualityRows(
    variants.map((v) => ({ height: v.size?.height, bitrate: v.bitrate })),
  );
  const maxHeight = player.maxResolution?.height;
  const audio = player.availableAudioTracks ?? [];
  return {
    player,
    variants,
    options,
    selected: options.find(({ id }) => variants[Number(id)].size.height === maxHeight)?.id ?? null,
    videoHeight: player.videoTrack?.size?.height,
    audio:
      audio.length > 1
        ? choices(audio, player.audioTrack, (track) => {
            if (track) setVideoPlayerSetting(player, 'audioTrack', track);
          })
        : undefined,
    captions: choices(player.availableSubtitleTracks ?? [], player.subtitleTrack, (track) => {
      setVideoPlayerSetting(player, 'subtitleTrack', track);
    }),
  };
}

export function useWatchTracks(
  { player }: PlaybackControls,
  film?: WatchMedia['filmAudio'],
): WatchTracks {
  const [tracks, setTracks] = useState(() => readTracks(player));
  if (tracks.player !== player) setTracks(readTracks(player));
  const refresh = useCallback(() => setTracks(readTracks(player)), [player]);
  useEventListener(player, 'sourceLoad', refresh);
  useEventListener(player, 'videoTrackChange', refresh);
  useEventListener(player, 'availableAudioTracksChange', refresh);
  useEventListener(player, 'availableSubtitleTracksChange', refresh);
  useEventListener(player, 'audioTrackChange', refresh);
  useEventListener(player, 'subtitleTrackChange', refresh);

  const { options, selected, variants, videoHeight, captions } = tracks;
  const audio = useWatchAudio(player, tracks.audio, film);
  const quality = useMemo<VideoTrackSelection | undefined>(() => {
    if (options.length <= 1) return;
    return {
      options,
      selected,
      onChange: (id) => {
        if (id !== null && !options.some((option) => option.id === id)) return;
        setVideoPlayerSetting(
          player,
          'maxResolution',
          id === null ? null : variants[Number(id)].size,
        );
        setTracks((current) =>
          current.variants === variants ? { ...current, selected: id } : current,
        );
      },
    };
  }, [player, options, selected, variants]);
  return { videoHeight, quality, audio, captions };
}
