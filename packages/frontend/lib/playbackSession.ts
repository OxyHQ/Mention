import { createPlaybackSession } from '@oxy.so/bloom/video-playback';

// Watch and short profile previews share one owner for explicit playback.
// Bloom also admits a single passive card when the foreground is free.
export const playbackSession = createPlaybackSession();
