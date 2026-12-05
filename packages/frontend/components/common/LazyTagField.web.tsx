import { type ComponentProps, lazy, Suspense, useState } from 'react';
import { View } from 'react-native';
import { loadedTagField, preloadTagField, type TagFieldModule } from './tagFieldLoader.web';

// Bloom's tag field is drawn by the feed builder and by the job form, which load
// in different async chunks, so a static import from each made Metro share it
// between them and hoist it into `__common`, which every page load downloads.
// They both go through one `import()` instead (tagFieldLoader.web.ts), and the
// loaders of the chunks that draw it start it together with their own
// (LazyFeedBuilder, sharedRouteScreens), so it is in before they render.

const LoadingTagField = lazy(() =>
  preloadTagField().then((module) => ({ default: module.TagField })),
);

/** The field's shell at Bloom's default (`md`) size, held while it loads. */
const TAG_FIELD_HEIGHT = 36;

/** Bloom's `TagField`, loaded with the first chunk that draws one. */
export function TagField(props: ComponentProps<TagFieldModule['TagField']>) {
  // Chosen once, so a field never swaps component type (and its draft) mid-edit.
  const [Loaded] = useState(() => loadedTagField()?.TagField);
  if (Loaded) return <Loaded {...props} />;
  return (
    <Suspense fallback={<View style={{ minHeight: TAG_FIELD_HEIGHT }} />}>
      <LoadingTagField {...props} />
    </Suspense>
  );
}

/**
 * Bloom's `commitTag`. Only the feed builder calls it, when it saves a draft
 * typed into a field, so the module has loaded by then; its loader awaits
 * `preloadTagField` before it renders at all.
 */
export const commitTag: TagFieldModule['commitTag'] = (...args) => {
  const module = loadedTagField();
  if (!module) throw new Error('commitTag ran before the tag field loaded');
  return module.commitTag(...args);
};
