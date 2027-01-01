import { useState, type ReactElement } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Dialog } from '@oxy.so/bloom/dialog';
import type { PlaybackControls } from '@/components/common/VideoPlayer';

export interface WatchStage {
  fullscreen: boolean;
  present?: (surface: ReactElement) => ReactElement;
  change: (enabled: boolean, controls: PlaybackControls) => void;
}

/** The Expo decoder stays above this presentation. Exactly one view displays it at a time. */
export function useWatchStage(): WatchStage {
  const [fullscreen, setFullscreen] = useState(false);
  const insets = useSafeAreaInsets();
  return {
    fullscreen,
    change: setFullscreen,
    present: fullscreen
      ? (surface) => (
          <Dialog
            open
            presentation="fullscreen"
            material="flat"
            testID="watch-player-fullscreen"
            contentPadding={0}
            scrollable={false}
            onClose={() => setFullscreen(false)}
            dismissOnBack
          >
            <View
              className="flex-1 bg-black"
              style={{
                paddingTop: insets.top,
                paddingBottom: insets.bottom,
                paddingLeft: insets.left,
                paddingRight: insets.right,
              }}
            >
              {surface}
            </View>
          </Dialog>
        )
      : undefined,
  };
}
