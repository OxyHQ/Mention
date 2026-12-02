import { useAuth } from '@oxy.so/services/ui/client';
import { useEffect, useRef, type RefObject } from 'react';
import type { VideoPlayer as ExpoVideoPlayer } from 'expo-video';
import VideoPlayer from '@/components/common/VideoPlayer';
import { useVideoPlaybackMetrics } from '@/hooks/useVideoPlaybackMetrics';
import type { VideoPreview } from './watchVideo';

export type WatchPlaybackSource = Pick<
  VideoPreview,
  'source' | 'fallbackSource' | 'poster' | 'duration'
>;

function WatchPlaybackObserver({
  player,
  postId,
  viewerId,
  durationSec,
  interruptRef,
}: {
  player: ExpoVideoPlayer;
  postId: string;
  viewerId: string;
  durationSec?: number;
  interruptRef: RefObject<(() => void) | undefined>;
}) {
  const interruptPlayback = useVideoPlaybackMetrics({
    player,
    surface: 'watch',
    viewerId,
    feedDescriptor: 'videos',
    postId,
    isActive: true,
    screenFocused: true,
    sessionActive: false,
    initialDurationSec: durationSec,
  });
  useEffect(() => {
    interruptRef.current = interruptPlayback;
    return () => {
      interruptRef.current = undefined;
    };
  }, [interruptRef, interruptPlayback]);
  return null;
}

export function WatchPlaybackVideo({
  video,
  postId,
  focused,
  onPlaybackStart,
}: {
  video: WatchPlaybackSource;
  postId: string;
  focused: boolean;
  onPlaybackStart?: () => void;
}) {
  const { user, canUsePrivateApi } = useAuth();
  const interruptRef = useRef<(() => void) | undefined>(undefined);
  const viewerId = focused && canUsePrivateApi ? user?.id : undefined;
  return (
    <VideoPlayer
      src={video.source}
      fallbackSrc={video.fallbackSource}
      poster={video.poster}
      contentFit="contain"
      controlsLayout="watch"
      onPlaybackStart={onPlaybackStart}
      playbackObserver={
        viewerId
          ? {
              render: (player) => (
                <WatchPlaybackObserver
                  player={player}
                  postId={postId}
                  viewerId={viewerId}
                  durationSec={video.duration}
                  interruptRef={interruptRef}
                />
              ),
              onSeek: () => interruptRef.current?.(),
            }
          : undefined
      }
      autoPlay
      style={{ width: '100%', height: '100%' }}
    />
  );
}
