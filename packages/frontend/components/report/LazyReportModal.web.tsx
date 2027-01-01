import { lazy, Suspense, type ComponentProps } from 'react';
import { FormSkeleton } from '@/components/loading/ContentSkeleton';

const Form = lazy(() =>
  import('./ReportModal').then(({ ReportModal }) => ({ default: ReportModal })),
);

export function ReportModal(props: ComponentProps<typeof Form>) {
  if (!props.visible) return null;
  return (
    <Suspense fallback={<FormSkeleton />}>
      <Form {...props} />
    </Suspense>
  );
}
