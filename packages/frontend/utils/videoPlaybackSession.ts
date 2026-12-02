import { AppState } from 'react-native';
import type { VideoPlayer } from 'expo-video';
import type { VideoPlaybackInteractionInput } from '@mention/shared-types';
import { VideoPlaybackMeasurement } from '@/utils/videoPlaybackMeasurement';
import { reportVideoPlayback } from '@/utils/feedTelemetry';

export interface VideoPlaybackSessionOptions {
  player: VideoPlayer;
  surface: VideoPlaybackInteractionInput['surface'];
  viewerId: string;
  feedDescriptor: VideoPlaybackInteractionInput['feedDescriptor'];
  initialDurationSec?: number;
  /** Whether the video is selected, on screen, outside PiP and in the foreground now. */
  canMeasure: () => boolean;
  /** Whether leaving the video now is a swipe away from it. */
  isSwipe: () => boolean;
}

export interface VideoPlaybackSession {
  /** A seek, a rate change or a hidden page: the next sample starts a new span. */
  interrupt(): void;
  /** Removes the listeners and reports the session if the video was exposed. */
  stop(): void;
}

/**
 * One selected video's playback measurement, from its player's events to the
 * `video_playback` report. `useVideoPlaybackMetrics` loads this module on
 * demand, so the measurement stays out of the web boot chunk.
 */
export function startVideoPlaybackSession({
  player,
  surface,
  viewerId,
  feedDescriptor,
  initialDurationSec,
  canMeasure,
  isSwipe,
}: VideoPlaybackSessionOptions): VideoPlaybackSession {
  const measurement = new VideoPlaybackMeasurement(initialDurationSec);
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

  return {
    interrupt: () => measurement.interrupt(),
    stop() {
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
    },
  };
}
