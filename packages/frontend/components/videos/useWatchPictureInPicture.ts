import type { RefObject } from 'react';
import type { VideoControlsProps } from '@oxy.so/bloom/video-controls';
import type { PlaybackControls } from '@/components/common/VideoPlayer';

// Native PiP belongs to the active Clips surface. Its activity-wide events
// cannot identify an individual Watch player.
export function useWatchPictureInPicture(
  _state: RefObject<Pick<PlaybackControls, 'getContainer'>>,
  _onOwnerChange?: (owner: boolean) => void,
): VideoControlsProps['onPictureInPictureChange'] {
  return undefined;
}
