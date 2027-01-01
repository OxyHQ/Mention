import { lazy, Suspense } from 'react';
import { WatchVideoSkeleton } from '@/components/loading/ContentSkeleton';

const WatchRoute = lazy(() => import('../[id]'));

export default function WatchMediaRoute() {
  return (
    <Suspense fallback={<WatchVideoSkeleton showDetails />}>
      <WatchRoute />
    </Suspense>
  );
}
