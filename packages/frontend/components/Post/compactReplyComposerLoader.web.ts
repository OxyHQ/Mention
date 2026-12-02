export type CompactReplyComposerModule = typeof import('./CompactReplyComposer');

// The one `import()` of the compact reply composer on the web (see
// LazyCompactReplyComposer.web.tsx). It lives apart from the component so the
// screens that preload it import nothing of it on native.
let loaded: CompactReplyComposerModule | undefined;
let loading: Promise<CompactReplyComposerModule> | undefined;

/** The composer's module once it has loaded; `undefined` until then. */
export function loadedCompactReplyComposer(): CompactReplyComposerModule | undefined {
  return loaded;
}

/** Starts loading the composer once; later calls share the same load. */
export function preloadCompactReplyComposer(): Promise<CompactReplyComposerModule> {
  loading ??= import('./CompactReplyComposer').then(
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
