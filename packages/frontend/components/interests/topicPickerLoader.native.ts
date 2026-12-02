// Native bundles have no async chunks: the screens import the topic picker
// directly (LazyTopicPicker.native.tsx), so there is nothing to preload, and this
// module imports nothing of it.

/** Nothing to load on native. */
export function preloadTopicPicker(): Promise<undefined> {
  return Promise.resolve(undefined);
}
