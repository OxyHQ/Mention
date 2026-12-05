export type VideoPlaybackSessionModule = typeof import('./videoPlaybackSession');

// The playback measurement is one async chunk on web, so it stays out of the
// boot chunk: the Watch player and the Clips pager both reach
// `useVideoPlaybackMetrics` from boot. This is its one `import()`.
let loaded: VideoPlaybackSessionModule | undefined;
let loading: Promise<VideoPlaybackSessionModule> | undefined;

/** The measurement, once it has loaded; `undefined` until then. */
export function loadedVideoPlaybackSession(): VideoPlaybackSessionModule | undefined {
  return loaded;
}

/** Loads the measurement once; later calls share the same load. */
export function loadVideoPlaybackSession(): Promise<VideoPlaybackSessionModule> {
  loading ??= import('./videoPlaybackSession').then(
    (module) => {
      loaded = module;
      return module;
    },
    (error: unknown) => {
      // A failed chunk load is retried by the next caller.
      loading = undefined;
      throw error;
    },
  );
  return loading;
}
