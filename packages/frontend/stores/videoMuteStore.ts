import { Platform } from 'react-native';
import { logger } from '@oxy.so/core/logger';
import { Storage } from '../utils/storage';
import {
  VideoMuteStore$$shared as store,
  VideoMuteStore$load,
  VideoMuteStore$setMuted,
  VideoMuteStore$toggleMuted,
  VideoMuteStore$applyDefault,
} from '@/Sources/MentionMedia/VideoMuteStore.bloom';
import { observableStore } from '@/lib/observableStore';

const VIDEO_MUTE_STORAGE_KEY = 'pref:global:videoMuted';

/**
 * Whether the viewer has interacted with this document — the browser's "sticky
 * activation", the thing its autoplay policy asks about.
 *
 * Browsers refuse to START media with sound before the first user gesture on a
 * page: `play()` rejects with `NotAllowedError` (seen on a profile with video,
 * opened fresh, by a viewer who had unmuted on an earlier visit). Muted
 * playback is always allowed, so on web the store never lets a video be
 * unmuted until this is true: the saved preference is not restored on a fresh
 * page, and an unmute asked for without a gesture behind it is refused. The
 * mute button is itself a gesture, so pressing it always works.
 *
 * `navigator.userActivation.hasBeenActive` where the browser has it; elsewhere
 * (older Safari) the first pointer, touch or key event this module sees, which
 * are the events that grant activation.
 */
let sawUserGesture = false;
const USER_ACTIVATION_EVENTS = ['pointerdown', 'touchend', 'keydown', 'click'] as const;

function noteUserGesture(): void {
  sawUserGesture = true;
  for (const type of USER_ACTIVATION_EVENTS)
    window.removeEventListener(type, noteUserGesture, true);
}

if (
  Platform.OS === 'web' &&
  typeof window !== 'undefined' &&
  typeof window.addEventListener === 'function'
) {
  for (const type of USER_ACTIVATION_EVENTS) window.addEventListener(type, noteUserGesture, true);
}

export function webMayPlayWithSound(): boolean {
  if (Platform.OS !== 'web') return true;
  const activation = (
    globalThis.navigator as
      | (Navigator & { userActivation?: { hasBeenActive?: boolean } })
      | undefined
  )?.userActivation;
  return activation?.hasBeenActive === true || sawUserGesture;
}

interface VideoMuteState {
  isMuted: boolean;
  isLoading: boolean;
  setMuted: (muted: boolean) => Promise<void>;
  toggleMuted: () => Promise<void>;
  loadMutedState: () => Promise<void>;
}

/*
 * Whether videos play with sound, for TS: a facade over
 * `Sources/MentionMedia/VideoMuteStore.bloom`'s `VideoMuteStore.shared`, the store `.bloom` readers
 * and Android read directly. Its rules (a page that may not start sound stays muted, a failed read
 * falls back to the default) live there; this file gives it the app's storage, the platform's
 * default (muted on web, where autoplay with sound needs a gesture; sound on native) and the
 * browser's autoplay policy.
 */

VideoMuteStore$applyDefault(store, Platform.OS === 'web');
store.mayPlayWithSound = webMayPlayWithSound;
store.reader = async () => {
  try {
    return (await Storage.get<boolean>(VIDEO_MUTE_STORAGE_KEY)) ?? undefined;
  } catch (error) {
    logger.error('Failed to load muted state', error);
    throw error;
  }
};
store.saver = async (muted: boolean) => {
  await Storage.set(VIDEO_MUTE_STORAGE_KEY, muted);
};

const actions = {
  setMuted: (muted: boolean) => VideoMuteStore$setMuted(store, muted),
  toggleMuted: () => VideoMuteStore$toggleMuted(store),
  loadMutedState: () => VideoMuteStore$load(store),
};

export const useVideoMuteStore = observableStore<typeof store, VideoMuteState>(
  store,
  ['isMuted', 'isLoading'],
  () => ({ isMuted: store.isMuted, isLoading: store.isLoading, ...actions }),
);
