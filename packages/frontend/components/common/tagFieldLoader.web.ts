export type TagFieldModule = typeof import('@oxy.so/bloom/tag-field');

// The one `import()` of the tag field on the web (see LazyTagField.web.tsx). It lives
// apart from the component so the loaders that preload it with their own chunk
// import nothing of it on native.
let loaded: TagFieldModule | undefined;
let loading: Promise<TagFieldModule> | undefined;

/** The tag field's module once it has loaded; `undefined` until then. */
export function loadedTagField(): TagFieldModule | undefined {
  return loaded;
}

/** Starts loading the tag field once; later calls share the same load. */
export function preloadTagField(): Promise<TagFieldModule> {
  loading ??= import('@oxy.so/bloom/tag-field').then(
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
