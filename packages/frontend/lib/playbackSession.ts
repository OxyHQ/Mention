import { createPlaybackSession } from '@oxy.so/bloom/audio-player';

// Watch and short profile previews share one owner for explicit playback.
// A passive video preview can observe this session without taking it over.
export const playbackSession = createPlaybackSession();
