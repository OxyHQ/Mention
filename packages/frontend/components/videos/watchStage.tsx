import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Platform } from 'react-native';
import * as ScreenOrientation from 'expo-screen-orientation';
import { VideoFullscreen } from '@oxy.so/bloom/video-controls';
import type { PlaybackControls } from '@/components/common/VideoPlayer';
import { watchRoute } from '@/components/watch/watchRoutes';

export interface WatchStage {
  fullscreen: boolean;
  onAspectRatio?: (ratio: number) => void;
  present?: (surface: ReactElement) => ReactElement;
  change: (enabled: boolean, controls: PlaybackControls) => void;
}

type StageSession = { fullscreen: boolean; change: (enabled: boolean) => void };
const WatchStageContext = createContext<StageSession | null>(null);

/** One presentation choice follows the active player through queue navigation.
 * An inactive stack entry cannot reopen a window or change the next picture's shape. */
export function WatchStageProvider({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  const [fullscreen, change] = useState(false);
  const active = watchRoute(pathname) === 'detail';
  if (!active && fullscreen) change(false);
  const value = useMemo(() => ({ fullscreen, change }), [fullscreen]);
  return <WatchStageContext.Provider value={value}>{children}</WatchStageContext.Provider>;
}

const inactive: WatchStage = { fullscreen: false, change: () => {} };

export function useWatchStage(focused = true): WatchStage {
  const session = useContext(WatchStageContext);
  // Keep the dimensions with the decoder. Native stacks retain older decoders,
  // whose metadata can arrive after another video becomes active.
  const [ratio, setRatio] = useState<number>();
  return useMemo<WatchStage>(() => {
    if (!session) throw new Error('Watch requires WatchStageProvider');
    if (!focused) return inactive;
    const { fullscreen, change } = session;
    return {
      fullscreen,
      change,
      onAspectRatio: setRatio,
      present: fullscreen
        ? (surface) => (
            <VideoFullscreen
              testID="watch-player-fullscreen"
              aspectRatio={ratio}
              orientation={Platform.OS === 'android' ? ScreenOrientation : undefined}
              onClose={() => change(false)}
            >
              {surface}
            </VideoFullscreen>
          )
        : undefined,
    };
  }, [session, focused, ratio]);
}
