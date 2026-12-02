import { type ComponentProps, lazy, Suspense, useState } from 'react';
import { View } from 'react-native';
import {
  type CompactReplyComposerModule,
  loadedCompactReplyComposer,
  preloadCompactReplyComposer,
} from './compactReplyComposerLoader.web';

// The compact reply composer is drawn by the post page, the watch page's
// details and the video replies panel, which load in different async chunks, so
// a static import from each made Metro share it between them and hoist it into
// `__common`, which every page load downloads. They all go through one
// `import()` instead (compactReplyComposerLoader.web.ts), and each of those
// modules starts it as it loads, so it is in before the reply footer renders.

type Props = ComponentProps<CompactReplyComposerModule['CompactReplyComposer']>;

const LoadingComposer = lazy(() =>
  preloadCompactReplyComposer().then((module) => ({ default: module.CompactReplyComposer })),
);

/** Bloom's compact composer's minimum height, held while it loads. */
const COMPOSER_HEIGHT = 44;

/** The compact reply composer, loaded with the first page that draws one. */
export function CompactReplyComposer(props: Props) {
  // Chosen once, so a composer never swaps component type (and its draft) mid-edit.
  const [Loaded] = useState(() => loadedCompactReplyComposer()?.CompactReplyComposer);
  if (Loaded) return <Loaded {...props} />;
  return (
    <Suspense fallback={<View style={{ minHeight: COMPOSER_HEIGHT }} />}>
      <LoadingComposer {...props} />
    </Suspense>
  );
}
