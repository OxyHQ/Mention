import type { AudioPreviewOptions } from '@oxy.so/bloom/audio-player';
import { startAudioUrl } from '@/lib/audioUrlPlayback';

/**
 * A radio station's stream on a phone: the platform decoder (ExoPlayer, AVPlayer)
 * plays an Icecast/Shoutcast stream and an HLS playlist alike, so it is one player.
 */
export const startRadioStream: AudioPreviewOptions['start'] = startAudioUrl;
