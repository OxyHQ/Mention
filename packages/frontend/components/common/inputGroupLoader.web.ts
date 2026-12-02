export type InputGroupModule = typeof import('@oxy.so/bloom/input-group');

// The one `import()` of Bloom's input group on the web (see LazyInputGroup.web.tsx).
// It lives apart from the component so the loaders that preload it with their
// own chunk import nothing of it on native.
let loaded: InputGroupModule | undefined;
let loading: Promise<InputGroupModule> | undefined;

/** The input group's module once it has loaded; `undefined` until then. */
export function loadedInputGroup(): InputGroupModule | undefined {
  return loaded;
}

/** Starts loading the input group once; later calls share the same load. */
export function preloadInputGroup(): Promise<InputGroupModule> {
  loading ??= import('@oxy.so/bloom/input-group').then(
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
