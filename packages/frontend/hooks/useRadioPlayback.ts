import {
  useAudioPreview,
  type AudioPreviewController,
  type AudioPreviewOptions,
} from '@oxy.so/bloom/audio-player';
import { createLogger } from '@oxy.so/core/logger';
import { useCallback, useMemo, useState } from 'react';
import { startRadioStream } from '@/lib/radioStream';
import { playbackSession } from '@/lib/playbackSession';

const logger = createLogger('useRadioPlayback');

export interface RadioPlaybackController extends AudioPreviewController {
  /** The last attempt failed (the station is down, or the browser cannot play it). Cleared by the next try. */
  failed: boolean;
}

/**
 * Play or stop one radio stream, straight from the station. Stopping and playing
 * again reconnects at the live edge, which is what a listener expects of radio.
 * One sound at a time: starting it stops whatever else the app was playing.
 */
export function useRadioPlayback(streamUrl: string | undefined): RadioPlaybackController {
  const [failed, setFailed] = useState(false);
  const onError = useCallback(() => {
    logger.warn('Unable to play a radio stream');
    setFailed(true);
  }, []);
  const start = useCallback<AudioPreviewOptions['start']>((source, update) => {
    setFailed(false);
    return startRadioStream(source, update);
  }, []);
  const options = useMemo<AudioPreviewOptions>(
    () => ({ session: playbackSession, start, onError }),
    [start, onError],
  );
  return { ...useAudioPreview(streamUrl, options), failed };
}
