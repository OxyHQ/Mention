import type React from 'react';
import { lazy, Suspense, type ComponentProps } from 'react';

/**
 * A feed's recommendation card on web: its own chunk, fetched the first time a
 * feed renders one, never startup JavaScript (~44 KB: the five card kinds, their
 * shell, carousel and suggestion reads).
 *
 * A card already renders nothing until its own suggestions arrive (an empty band
 * is a worse interruption than none), so it appears the way it did, once its
 * chunk and its data are there. The feed rows key it per slot, so a recycled
 * cell still remounts the card. Native takes the module directly
 * (`./FeedInterstitialSlot.tsx`).
 */
const FeedInterstitial = lazy(() => import('./FeedInterstitial'));

export default function FeedInterstitialSlot(
  props: ComponentProps<typeof FeedInterstitial>,
): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <FeedInterstitial {...props} />
    </Suspense>
  );
}
