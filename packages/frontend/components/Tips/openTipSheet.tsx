import { lazy, Suspense } from 'react';
import { presentSheet } from '@/utils/sheet';

// The sheet (amount field, Bloom admonition) is only paid for when someone opens a tip.
const TipSheet = lazy(() => import('./TipSheet').then((module) => ({ default: module.TipSheet })));

/** Opens the amount step of a tip to `creatorId`, from a post (`postId`) or their profile. */
export function openTipSheet(target: { creatorId: string; creatorName: string; postId?: string }) {
  void presentSheet(
    (surface) => (
      <Suspense fallback={null}>
        <TipSheet {...target} onClose={surface.dismiss} />
      </Suspense>
    ),
    { label: target.creatorName },
  );
}
