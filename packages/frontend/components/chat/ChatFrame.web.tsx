import { lazy, Suspense, type PropsWithChildren } from 'react';
import { List } from '@oxy.so/bloom/list';

const AlloWorkspace = lazy(() => import('./AlloWorkspace.web'));

// Keep the provider mounted while the inner route changes. Other tabs never
// import the chat engine or register a device to display a link.
export function ChatFrame({ children }: PropsWithChildren) {
  return (
    <Suspense fallback={<List loading />}>
      <AlloWorkspace>{children}</AlloWorkspace>
    </Suspense>
  );
}
