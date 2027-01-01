import { lazy, Suspense, type ComponentProps } from 'react';
import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';

const Form = lazy(() =>
  import('./TopicPicker').then(({ TopicPicker }) => ({ default: TopicPicker })),
);

export function TopicPicker(props: ComponentProps<typeof Form>) {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <Form {...props} />
    </Suspense>
  );
}
