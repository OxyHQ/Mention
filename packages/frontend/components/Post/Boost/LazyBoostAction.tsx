import { lazy, Suspense } from 'react';
import type { BoostActionProps } from './BoostAction';

const BoostAction = lazy(() =>
  import('./BoostAction').then((module) => ({ default: module.BoostAction })),
);

export function LazyBoostAction(props: BoostActionProps) {
  return (
    <Suspense fallback={null}>
      <BoostAction {...props} />
    </Suspense>
  );
}
