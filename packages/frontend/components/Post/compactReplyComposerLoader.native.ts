// Native bundles have no async chunks: the screens import the composer directly
// (LazyCompactReplyComposer.native.tsx), so there is nothing to preload, and
// this module imports nothing of it.

/** Nothing to load on native. */
export function preloadCompactReplyComposer(): Promise<undefined> {
  return Promise.resolve(undefined);
}
