# G14: lazy loading (a code-split boundary) has no spelling in Bloom

Mention keeps screens out of the first download by loading them on demand: a `lazy(() => import(...))`
behind `Suspense`, with the chunk named in `bundle-budgets.json`'s `deferredSources`, so the gate fails when
a second importer drags it back into the page. The language has no such boundary.

## Repro

`packages/frontend/components/settings/MentionSettingsProvider.tsx` (the first open of Settings loads the
dialog and its pages):

```tsx
const MentionSettingsModal = lazy(() =>
  Promise.all([import('./MentionSettingsModal.bloom'), preloadTopicPicker()]).then(([m]) => ({
    default: (props) => toElement(m.MentionSettingsModal(props)),
  })),
);
// ... <Suspense fallback={null}><MentionSettingsModal ... /></Suspense>
```

```bash
bloomc migrate --report components/settings/MentionSettingsProvider.tsx   # Bloom main's tool
# refused: import:dynamic: a dynamic `import()`
```

In a `.bloom` file there is no `import()` to write and nothing that says "this module is its own chunk,
loaded when this view is first drawn": `import X` of a module is static, and the compiler bundles it with
its importer. A static import of the dialog in `MentionSettingsProvider.bloom` would put the dialog and all
of its pages in the startup chunk (and break the `deferredSources` gate).

## Who is held by it

38 files named `Lazy*`/`*Loader` (23 `Lazy*.tsx`, most a 3 to 40 line wrapper with `.web` and `.native`
forks), 60 non-test files with an `import()`, and `MentionSettingsProvider`. They stay TypeScript until
the language has one of:

- a `lazy` modifier or node (`LazyView(Module.View)`, drawn after its chunk loads, a placeholder until
  then) that the web target splits and the native targets draw at once (Kotlin and Swift have no chunk);
- or `import()` in `.bloom`, returning a module value, plus a way to draw a view from it.

The web build's chunks are a React-Metro matter today (`docs/web-shared-chunk-groups.md`); the DOM
renderer (`bloom build web --renderer dom`) would need its own rule for the same.

## Interim

None needed: the `.tsx` wrappers keep working. A file that is only a `lazy()` of a `.bloom` module (such as
`LazyVideoReplies`) can stay as it is without blocking the module behind it from becoming pure.
