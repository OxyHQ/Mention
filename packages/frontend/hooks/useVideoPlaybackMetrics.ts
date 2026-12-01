import { useCallback, useEffect, useEffectEvent, useRef } from 'react';
import { AppState } from 'react-native';
import type { VideoPlayer } from 'expo-video';
import type { VideoPlaybackInteractionInput } from '@mention/shared-types';
import type { VideoPlaybackSession } from '@/utils/videoPlaybackSession';

type SessionModule = typeof import('@/utils/videoPlaybackSession');

// The measurement loads on demand, so it stays out of the web boot chunk (the
// Watch player and the Clips pager both reach this hook from boot). The first
// hook to render starts the load; a player needs its media before it can play,
// so the module is in by the time there is playback to count.
let sessionModule: SessionModule | undefined;
let sessionModuleLoad: Promise<SessionModule> | undefined;

/** Loads the playback measurement once; later calls share the same load. */
export function loadVideoPlaybackSession(): Promise<SessionModule> {
  sessionModuleLoad ??= import('@/utils/videoPlaybackSession').then(
    (module) => {
      sessionModule = module;
      return module;
    },
    (error: unknown) => {
      // A failed chunk load is retried by the next hook that renders.
      sessionModuleLoad = undefined;
      throw error;
    },
  );
  return sessionModuleLoad;
}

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
  const sessionRef = useRef<VideoPlaybackSession | undefined>(undefined);
  if (!sessionModule) void loadVideoPlaybackSession().catch(() => undefined);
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

    let session: VideoPlaybackSession | undefined;
    let stopped = false;
    const start = ({ startVideoPlaybackSession }: SessionModule) => {
      session = startVideoPlaybackSession({
        player,
        surface,
        viewerId,
        feedDescriptor,
        initialDurationSec: readInitialDuration(),
        canMeasure,
        isSwipe,
      });
      sessionRef.current = session;
    };
    if (sessionModule) start(sessionModule);
    else
      loadVideoPlaybackSession().then(
        (module) => {
          if (!stopped) start(module);
        },
        () => undefined,
      );

    return () => {
      stopped = true;
      sessionRef.current = undefined;
      session?.stop();
    };
  }, [feedDescriptor, player, postId, selected, surface, viewerId]);

  useEffect(() => {
    if (sessionActive) sessionRef.current?.interrupt();
  }, [sessionActive]);

  // The scrubber and platform transport are the only explicit seek paths.
  return useCallback(() => sessionRef.current?.interrupt(), []);
}
