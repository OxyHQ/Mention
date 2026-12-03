import { preloadInputGroup } from '@/components/common/inputGroupLoader';
import { FormSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import { lazy, Suspense } from 'react';
import type { ComposeScreenProps } from './ComposeScreen';
import { toElement } from '@oxy.so/bloom-language/core';

// The composer is served by two routes, `/compose` and the `/write` tab. Each
// route is its own async chunk, so a static import from both would make Metro
// share the composer between them and hoist it into `__common`, which every
// page load downloads. Both routes render through this one boundary instead,
// so the composer is a single chunk fetched when someone opens it. The input
// group its poll options draw is its own chunk, fetched alongside, so it is in
// by the first render.
const ComposeScreen = lazy(() =>
  Promise.all([import('./ComposeScreen'), preloadInputGroup()]).then(([module]) => module),
);

export default function LazyComposeScreen(props: ComposeScreenProps) {
  return (
    <Suspense fallback={toElement(FormSkeleton())}>
      <ComposeScreen {...props} />
    </Suspense>
  );
}
