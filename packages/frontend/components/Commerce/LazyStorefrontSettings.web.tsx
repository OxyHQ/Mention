import { lazy, Suspense, type ComponentProps } from 'react';
import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';

const Form = lazy(() =>
  import('./StorefrontSettings').then(({ StorefrontSettings }) => ({
    default: StorefrontSettings,
  })),
);

export function StorefrontSettings(props: ComponentProps<typeof Form>) {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <Form {...props} />
    </Suspense>
  );
}
