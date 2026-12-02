export type TopicPickerModule = typeof import('./TopicPicker.bloom');

// The one `import()` of the topic picker on the web (see LazyTopicPicker.web.tsx). It lives
// apart from the component so the loaders that preload it with their own chunk
// import nothing of it on native.
let loaded: TopicPickerModule | undefined;
let loading: Promise<TopicPickerModule> | undefined;

/** The topic picker's module once it has loaded; `undefined` until then. */
export function loadedTopicPicker(): TopicPickerModule | undefined {
  return loaded;
}

/** Starts loading the topic picker once; later calls share the same load. */
export function preloadTopicPicker(): Promise<TopicPickerModule> {
  loading ??= import('./TopicPicker.bloom').then(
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
