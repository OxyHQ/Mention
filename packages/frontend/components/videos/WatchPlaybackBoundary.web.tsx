import { lazy, Suspense, type ComponentProps } from 'react';
import { createLogger } from '@oxy.so/core/logger';
import type { WatchPlaybackVideo } from './WatchPlaybackVideo';

const logger = createLogger('watchPlayback');
const load = () =>
  import('./WatchPlaybackVideo').then(({ WatchPlaybackVideo }) => ({
    default: WatchPlaybackVideo,
  }));
let chunk: ReturnType<typeof load> | undefined;
const playerChunk = () => (chunk ??= load());
const Player = lazy(playerChunk);

// The shell is shared by every route. Start fetching the controls alongside
// the detail read, without constructing a decoder or accessing any media.
export async function preloadWatchPlayback() {
  try {
    await playerChunk();
  } catch (error) {
    chunk = undefined;
    logger.debug('Watch player preload failed', { error });
  }
}

export function LazyWatchPlaybackVideo(props: ComponentProps<typeof WatchPlaybackVideo>) {
  const poster = props.video.poster;
  return (
    <Suspense
      fallback={
        poster ? <img alt="" className="h-full w-full object-contain" src={poster} /> : null
      }
    >
      <Player {...props} />
    </Suspense>
  );
}
