import { createContext, useCallback, useContext, useState, useSyncExternalStore } from 'react';
import type { PlaybackControls } from '@/components/common/VideoPlayer';

/** A detail session owns the browser grant. Deck and standalone players use their own stage. */
export const WatchFullscreenTarget = createContext<HTMLElement | null>(null);

export function useIsFullscreen(target: Element | null) {
  const doc = target?.ownerDocument;
  const subscribe = useCallback(
    (notify: () => void) => {
      doc?.addEventListener('fullscreenchange', notify);
      return () => doc?.removeEventListener('fullscreenchange', notify);
    },
    [doc],
  );
  return useSyncExternalStore(
    subscribe,
    () => !!target && doc?.fullscreenElement === target,
    () => false,
  );
}

export function exitWatchFullscreen(target: Element) {
  const doc = target.ownerDocument;
  if (doc.fullscreenElement === target) {
    // The browser may already be processing Escape or removing the document.
    void doc.exitFullscreen().catch(() => {});
  }
}

/** Take the containing stage fullscreen so controls and captions stay above the actual element. */
export function useWatchStage() {
  const shared = useContext(WatchFullscreenTarget);
  const [local, setLocal] = useState<Element | null>(null);
  const fullscreen = useIsFullscreen(shared ?? local);
  return {
    fullscreen,
    change: (
      enabled: boolean,
      state: Pick<PlaybackControls, 'getContainer' | 'onSystemFullscreen'>,
    ) => {
      const stage = shared ?? state.getContainer();
      if (!stage?.requestFullscreen || !stage.ownerDocument.fullscreenEnabled) {
        state.onSystemFullscreen();
        return;
      }
      if (enabled) {
        if (!shared) setLocal(stage);
        void stage.requestFullscreen().catch(state.onSystemFullscreen);
      } else {
        exitWatchFullscreen(stage);
      }
    },
  };
}
