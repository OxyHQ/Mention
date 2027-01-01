import { useEffect, useRef, useState } from 'react';
import type { PlaybackControls } from '@/components/common/VideoPlayer';

/** Take the containing stage fullscreen so controls and captions stay above the actual element. */
export function useWatchStage() {
  const [fullscreen, setFullscreen] = useState(false);
  const host = useRef<Element | null>(null);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const changed = () =>
      setFullscreen(!!host.current && document.fullscreenElement === host.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  return {
    fullscreen,
    change: (enabled: boolean, state: PlaybackControls) => {
      const stage = state.getContainer();
      if (!stage?.requestFullscreen || !stage.ownerDocument.fullscreenEnabled) {
        state.onSystemFullscreen();
        return;
      }
      host.current = stage;
      if (enabled) {
        void stage.requestFullscreen().catch(state.onSystemFullscreen);
      } else if (stage.ownerDocument.fullscreenElement === stage) {
        void stage.ownerDocument
          .exitFullscreen()
          .catch(() => setFullscreen(stage.ownerDocument.fullscreenElement === stage));
      }
    },
  };
}
