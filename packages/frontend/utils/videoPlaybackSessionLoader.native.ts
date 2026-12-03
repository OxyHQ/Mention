import * as session from './videoPlaybackSession';

export type VideoPlaybackSessionModule = typeof session;

// Native bundles have no async chunks, so the measurement is required with the
// hook and is always loaded. Native never uses `import()` for it: there Expo's
// asyncRequire evaluates the target synchronously, inside the render that asked
// for it, and on the Pixel 8a's release build (2026-12-02) it threw "Cannot find
// module" from the first reel and took the app to its error boundary.

/** The measurement, always loaded on native. */
export function loadedVideoPlaybackSession(): VideoPlaybackSessionModule | undefined {
  return session;
}

/** Resolves at once with the measurement. */
export function loadVideoPlaybackSession(): Promise<VideoPlaybackSessionModule> {
  return Promise.resolve(session);
}
