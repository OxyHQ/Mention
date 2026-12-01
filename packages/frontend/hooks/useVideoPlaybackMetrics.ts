import { useCallback, useEffect, useEffectEvent, useRef } from 'react';
import { AppState } from 'react-native';
import type { VideoPlayer } from 'expo-video';
import type { VideoPlaybackInteractionInput } from '@mention/shared-types';
import { VideoPlaybackMeasurement } from '@/utils/videoPlaybackMeasurement';
import { reportVideoPlayback } from '@/utils/feedTelemetry';

export type VideoPlaybackFeedDescriptor = VideoPlaybackInteractionInput['feedDescriptor'];

interface VideoPlaybackMetricsOptions {
  player: VideoPlayer;
  surface: VideoPlaybackInteractionInput['surface'];
  viewerId?: string;
  feedDescriptor?: VideoPlaybackFeedDescriptor;
  postId: string;
  isActive: boolean;
  screenFocused: boolean;
  sessionActive: boolean;
  ownsSession?: boolean;
  initialDurationSec?: number;
}

const isForeground = () => AppState.currentState == null || AppState.currentState === 'active';

/** Measure only the selected, foreground video. PiP stays out of the baseline. */
export function useVideoPlaybackMetrics({
  player,
  surface,
  viewerId,
  feedDescriptor,
  postId,
  isActive,
  screenFocused,
  sessionActive,
  ownsSession,
  initialDurationSec,
}: VideoPlaybackMetricsOptions): () => void {
  const measurementRef = useRef<VideoPlaybackMeasurement | undefined>(undefined);
  // PiP resizing can move the pager's viewability to another slide. The
  // owner keeps its exposure through that resize, with sampling paused.
  const selected = (isActive && screenFocused) || Boolean(ownsSession);
  const canMeasure = useEffectEvent(
    () => isActive && screenFocused && !sessionActive && !ownsSession && isForeground(),
  );
  const isSwipe = useEffectEvent(
    () =>
      surface === 'clips' &&
      !isActive &&
      screenFocused &&
      !sessionActive &&
      !ownsSession &&
      isForeground(),
  );
  const readInitialDuration = useEffectEvent(() => initialDurationSec);

  useEffect(() => {
    if (!selected || !viewerId || !feedDescriptor || !postId) return;

    const measurement = new VideoPlaybackMeasurement(readInitialDuration());
    measurementRef.current = measurement;
    let exposed = canMeasure();
    let ready = player.status === 'readyToPlay';
    let playing = player.playing;
    let rate = player.playbackRate || 1;
    let durationRead = false;
    const readPlayerDuration = () => {
      const duration = player.duration;
      measurement.setDuration(duration);
      durationRead = Number.isFinite(duration) && duration > 0;
    };
    const collect = (position: number) => {
      if (!canMeasure() || !ready || !playing) {
        measurement.interrupt();
        return;
      }
      exposed = true;
      if (!durationRead) readPlayerDuration();
      measurement.sample(position, performance.now(), rate);
    };
    if (ready) readPlayerDuration();
    collect(player.currentTime);

    const listeners = [
      player.addListener('timeUpdate', ({ currentTime }) => collect(currentTime)),
      player.addListener('playingChange', ({ isPlaying }) => {
        playing = isPlaying;
        collect(player.currentTime);
      }),
      player.addListener('statusChange', ({ status }) => {
        ready = status === 'readyToPlay';
        if (ready) readPlayerDuration();
        collect(player.currentTime);
      }),
      player.addListener('playbackRateChange', ({ playbackRate }) => {
        measurement.interrupt();
        rate = playbackRate;
      }),
      player.addListener('sourceChange', () => {
        durationRead = false;
        measurement.interrupt();
      }),
      player.addListener('playToEnd', () => {
        if (canMeasure() && ready) measurement.end(performance.now(), rate);
      }),
    ];
    const visibility = AppState.isAvailable
      ? AppState.addEventListener('change', (state) => {
          measurement.interrupt();
          if (state === 'active' && canMeasure()) exposed = true;
        })
      : undefined;

    return () => {
      measurementRef.current = undefined;
      for (const listener of listeners) listener.remove();
      visibility?.remove();
      if (!exposed) return;
      const summary = measurement.summary();
      reportVideoPlayback(
        {
          event: 'video_playback',
          surface,
          feedDescriptor,
          ...summary,
          swipedAway: (ready || summary.playedMs > 0) && isSwipe(),
        },
        viewerId,
      );
    };
  }, [feedDescriptor, player, postId, selected, surface, viewerId]);

  useEffect(() => {
    if (sessionActive) measurementRef.current?.interrupt();
  }, [sessionActive]);

  // The scrubber and platform transport are the only explicit seek paths.
  return useCallback(() => measurementRef.current?.interrupt(), []);
}
