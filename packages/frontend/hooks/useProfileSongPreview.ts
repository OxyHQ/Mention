import {
  useAudioPreview,
  type AudioPreviewController,
  type AudioPreviewOptions,
} from '@oxy.so/bloom/audio-player';
import { createLogger } from '@oxy.so/core/logger';
import { startAudioUrl } from '@/lib/audioUrlPlayback';
import { playbackSession } from '@/lib/playbackSession';

const logger = createLogger('useProfileSongPreview');

const options: AudioPreviewOptions = {
  session: playbackSession,
  start: startAudioUrl,
  onError: () => logger.warn('Unable to play a profile preview'),
};

export type ProfileSongPreviewController = AudioPreviewController;

export function useProfileSongPreview(
  previewUrl: string | undefined,
): ProfileSongPreviewController {
  return useAudioPreview(previewUrl, options);
}
