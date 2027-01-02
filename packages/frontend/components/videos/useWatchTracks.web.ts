import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { PlaybackControls } from '@/components/common/VideoPlayer';
import { hlsForVideo } from '@/lib/hlsPlayback';
import { qualityRows, type WatchMedia } from './watchMedia';
import { useWatchAudio, type AudioTracks } from './useWatchAudio';
import type { VideoControlsProps } from '@oxy.so/bloom/video-controls';

type WatchTracks = Pick<VideoControlsProps, 'quality' | 'captions' | 'videoHeight'> & {
  audio?: AudioTracks;
};

// Browsers that decode HLS themselves expose this optional HTMLMediaElement API.
interface BrowserTrack {
  enabled: boolean;
  label?: string;
  language?: string;
  kind?: string;
}
type BrowserTracks = ArrayLike<BrowserTrack> & Partial<EventTarget>;
type VideoWithTracks = HTMLVideoElement & { audioTracks?: BrowserTracks };

function browserAudio(list: BrowserTracks, update: () => void): AudioTracks {
  const tracks = Array.from(list);
  const active = tracks.findIndex((track) => track.enabled);
  return {
    options: tracks.map((track, i) => ({
      id: String(i),
      label: track.label || track.language || String(i + 1),
      language: track.language,
      description: track.kind === 'descriptions' || track.kind === 'main-desc',
    })),
    selected: active < 0 ? null : String(active),
    onChange(id) {
      const selected = id === null ? undefined : tracks[Number(id)];
      const current = Array.from(list);
      if (!selected || !current.includes(selected)) return;
      for (const track of current) track.enabled = track === selected;
      update();
    },
  };
}

export function useWatchTracks(
  { player, getContainer }: PlaybackControls,
  film?: WatchMedia['filmAudio'],
): WatchTracks {
  const [tracks, setTracks] = useState<WatchTracks>({});
  // The containing view publishes a fresh callback with every clock tick.
  // Resolve the element when binding a player, without rebinding on each tick.
  const resolveVideo = useEffectEvent(() => getContainer()?.querySelector('video'));
  useEffect(() => {
    const video = resolveVideo();
    if (!video) return;
    let list: BrowserTracks | undefined;
    const trackEvents = ['addtrack', 'removetrack', 'change'];
    const bindList = (next?: BrowserTracks) => {
      if (next === list) return;
      for (const name of trackEvents) list?.removeEventListener?.(name, update);
      list = next;
      for (const name of trackEvents) list?.addEventListener?.(name, update);
    };
    const update = () => {
      const hls = hlsForVideo(video);
      bindList(hls ? undefined : (video as VideoWithTracks).audioTracks);
      const next: WatchTracks = {
        videoHeight: video.videoHeight || player.videoTrack?.size?.height,
      };
      if (hls) {
        const options = qualityRows(hls.levels);
        if (options.length > 1)
          next.quality = {
            // nextLevel can still describe buffered frames while paused. The
            // settings menu reflects the reader's choice immediately.
            options,
            selected: hls.autoLevelEnabled ? null : String(hls.manualLevel),
            onChange: (id) => {
              if (id !== null && !options.some((option) => option.id === id)) return;
              hls.nextLevel = id === null ? -1 : Number(id);
              update();
            },
          };
        if (hls.audioTracks.length > 1)
          next.audio = {
            options: hls.audioTracks.map((t, i) => ({
              id: String(i),
              label: t.name || t.lang || String(i + 1),
              language: t.lang,
              description: t.characteristics?.includes('public.accessibility.describes-video'),
            })),
            selected: hls.audioTrack < 0 ? null : String(hls.audioTrack),
            onChange: (id) => {
              if (id !== null) {
                hls.audioTrack = Number(id);
                update();
              }
            },
          };
        if (hls.subtitleTracks.length)
          next.captions = {
            options: hls.subtitleTracks.map((t, i) => ({
              id: String(i),
              label: t.name || t.lang || String(i + 1),
            })),
            selected: hls.subtitleTrack < 0 ? null : String(hls.subtitleTrack),
            onChange: (id) => {
              hls.subtitleTrack = id === null ? -1 : Number(id);
              update();
            },
          };
      } else if (list && list.length > 1) {
        next.audio = browserAudio(list, update);
      }
      setTracks(next);
    };
    update();
    const events = ['loadedmetadata', 'resize', 'canplay', 'emptied'];
    for (const event of events) video.addEventListener(event, update);
    return () => {
      bindList(undefined);
      for (const event of events) video.removeEventListener(event, update);
    };
  }, [player]);
  const audio = useWatchAudio(player, tracks.audio, film);
  return useMemo(() => ({ ...tracks, audio }), [tracks, audio]);
}
