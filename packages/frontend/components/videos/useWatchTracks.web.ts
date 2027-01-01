import { useEffect, useEffectEvent, useState } from 'react';
import type { PlaybackControls } from '@/components/common/VideoPlayer';
import { hlsForVideo } from '@/lib/hlsPlayback';
import { qualityRows } from './watchMedia';
import type { VideoControlsProps } from '@oxy.so/bloom/video-controls';

type WatchTracks = Pick<VideoControlsProps, 'quality' | 'audio' | 'captions' | 'videoHeight'>;

export function useWatchTracks({ player, getContainer }: PlaybackControls): WatchTracks {
  const [tracks, setTracks] = useState<WatchTracks>({});
  // The containing view publishes a fresh callback with every clock tick.
  // Resolve the element when binding a player, without rebinding on each tick.
  const resolveVideo = useEffectEvent(() => getContainer()?.querySelector('video'));
  useEffect(() => {
    const video = resolveVideo();
    if (!video) return;
    const update = () => {
      const hls = hlsForVideo(video);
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
      }
      setTracks(next);
    };
    update();
    const events = ['loadedmetadata', 'resize', 'canplay', 'emptied'];
    for (const event of events) video.addEventListener(event, update);
    return () => {
      for (const event of events) video.removeEventListener(event, update);
    };
  }, [player]);
  return tracks;
}
