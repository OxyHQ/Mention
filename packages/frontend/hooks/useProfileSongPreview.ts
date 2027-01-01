import {
  useAudioPreview,
  type AudioPreviewController,
  type AudioPreviewOptions,
} from '@oxy.so/bloom/audio-player';
import { createLogger } from '@oxy.so/core/logger';
import { createAudioPlayer, setAudioModeAsync, type AudioStatus } from 'expo-audio';
import { playbackSession } from '@/lib/playbackSession';

const logger = createLogger('useProfileSongPreview');

// Only a play gesture should set up an audio session. Retain the app's silent
// switch policy and let subsequent gestures retry if setup was interrupted.
let configured = false;
function configureAudioMode(): void {
  if (configured) return;
  configured = true;
  void setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'mixWithOthers' }).catch(
    () => {
      configured = false;
      logger.warn('Unable to configure audio mode for a profile preview');
    },
  );
}

const start: AudioPreviewOptions['start'] = (source, update) => {
  configureAudioMode();
  const player = createAudioPlayer(source);
  let subscription: { remove(): void } | undefined;
  let started = false;

  function dispose(): void {
    try {
      subscription?.remove();
    } finally {
      try {
        player.pause();
      } finally {
        player.remove();
      }
    }
  }

  try {
    subscription = player.addListener('playbackStatusUpdate', (status: AudioStatus) => {
      if (status.error || status.playbackState === 'failed') {
        update({ error: status.error ?? status.playbackState });
      } else if (status.didJustFinish || status.playbackState === 'ended') {
        update('ended');
      } else if (status.isBuffering || status.timeControlStatus === 'waiting') {
        // Android reports the intended playing state during buffering.
        update('loading');
      } else if (status.playing) {
        started = true;
        update('playing');
      } else if (started && !player.playing) {
        // Expo web can emit a loaded-data snapshot at time zero after its
        // play event. The player still intends to play until a real pause.
        update('paused');
      }
    });
    player.play();
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
};

const options: AudioPreviewOptions = {
  session: playbackSession,
  start,
  onError: () => logger.warn('Unable to play a profile preview'),
};

export type ProfileSongPreviewController = AudioPreviewController;

export function useProfileSongPreview(
  previewUrl: string | undefined,
): ProfileSongPreviewController {
  return useAudioPreview(previewUrl, options);
}
