import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { WatchStageProvider } from './watchStage';
import { useScreenInsets } from '@oxy.so/bloom/screen';
import { WatchPlaybackVideo, type WatchPlaybackSource } from './WatchPlaybackVideo';

export interface WatchPlayerSurfaceProps {
  video: WatchPlaybackSource & { post: { id: string }; mediaIndex: number };
  focused: boolean;
  dockable: boolean;
  concealed: boolean;
  canContinue: boolean;
  children: ReactNode;
}

export interface WatchPlaybackProviderProps {
  pathname: string;
  children: ReactNode;
}

export interface WatchVideoRailFrameProps {
  postId: string;
  children: ReactNode;
}

export function WatchPlaybackProvider({ children, pathname }: WatchPlaybackProviderProps) {
  return <WatchStageProvider pathname={pathname}>{children}</WatchStageProvider>;
}

export function WatchBrowseRail({ children }: { children: ReactNode }) {
  return children;
}

export function WatchPlayerSurface({
  video,
  concealed,
  focused,
  children,
}: WatchPlayerSurfaceProps) {
  const { height } = useWindowDimensions();
  const insets = useScreenInsets();
  // A short landscape screen still needs the timeline and two rows of actions.
  const maxHeight = Math.max(156, height - (insets?.top ?? 0) - (insets?.bottom ?? 0));
  return (
    <View
      testID="watch-player-inline"
      style={{ maxHeight }}
      className="aspect-video w-full items-center justify-center overflow-hidden bg-black"
    >
      {concealed ? (
        children
      ) : (
        <WatchPlaybackVideo
          key={`${video.post.id}:${video.mediaIndex}:${video.media?.history?.viewerId ?? ''}`}
          video={video}
          allowAdvance={focused}
        />
      )}
    </View>
  );
}

export function WatchVideoRailFrame({ children }: WatchVideoRailFrameProps) {
  return <View testID="watch-video-rail">{children}</View>;
}
