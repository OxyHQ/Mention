import { useLayoutEffect, useState, type RefObject } from 'react';
import type { VideoControlsProps } from '@oxy.so/bloom/video-controls';
import type { PlaybackControls } from '@/components/common/VideoPlayer';

type Change = VideoControlsProps['onPictureInPictureChange'];

/** The same element moves between inline, dock and fullscreen. The browser
 * owns the window and can open or close it independently of the controls. */
export function useWatchPictureInPicture(
  state: RefObject<Pick<PlaybackControls, 'getContainer'>>,
  onOwnerChange?: (owner: boolean) => void,
): Change {
  const [change, setChange] = useState<Change>();
  useLayoutEffect(() => {
    if (!onOwnerChange) return;
    const video = state.current.getContainer()?.querySelector('video');
    if (!video) return;
    const doc = video.ownerDocument;
    if (
      !doc.pictureInPictureEnabled ||
      typeof video.requestPictureInPicture !== 'function' ||
      typeof doc.exitPictureInPicture !== 'function'
    )
      return;

    let live = true;
    let pending = false;
    let blocked = false;
    const owns = () => doc.pictureInPictureElement === video;
    const ready = () =>
      !blocked &&
      doc.pictureInPictureEnabled &&
      !video.disablePictureInPicture &&
      !video.error &&
      video.readyState >= video.HAVE_METADATA &&
      video.videoWidth > 0;

    const release = () => {
      // exitPictureInPicture is document-wide. Never close a newer player or Clips.
      if (owns()) void doc.exitPictureInPicture().catch(() => {});
    };
    const sync = () => {
      const active = owns();
      onOwnerChange(active);
      setChange(() => (active || ready() ? request : undefined));
    };
    const request = async (enabled: boolean) => {
      if (!live || pending || enabled === owns()) return;
      if (enabled && (!video.isConnected || !ready())) return;
      pending = true;
      try {
        // Keep the request in the user gesture, including the compact menu.
        if (enabled) await video.requestPictureInPicture();
        else await doc.exitPictureInPicture();
      } catch (error) {
        // Missing user activation and a racing system close can be retried.
        if (
          error instanceof DOMException &&
          (error.name === 'SecurityError' || error.name === 'NotSupportedError')
        ) {
          blocked = true;
        }
      } finally {
        pending = false;
        if (live) sync();
        else if (enabled) release();
      }
    };
    const events = [
      'loadedmetadata',
      'resize',
      'emptied',
      'error',
      'enterpictureinpicture',
      'leavepictureinpicture',
    ];
    for (const name of events) video.addEventListener(name, sync);
    sync();
    return () => {
      live = false;
      for (const name of events) video.removeEventListener(name, sync);
      release();
      onOwnerChange(false);
      setChange(undefined);
    };
  }, [state, onOwnerChange]);
  return onOwnerChange ? change : undefined;
}
