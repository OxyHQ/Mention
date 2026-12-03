import { lazy, Suspense } from 'react';
import { ErrorBoundary } from '@oxy.so/bloom/error-boundary';
import { Screen } from '@oxy.so/bloom/screen';
import { reportBoundaryError } from '@/components/AppRootErrorBoundary';
import { FeedSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

// Load the Deck route registry and controls together when the workspace opens.
// The ordinary shell needs only the saved preferences and its layout switch.
const loadDeckPanels = () => import('./DeckColumn');
const LazyColumn = lazy(() => loadDeckPanels().then(({ DeckColumn }) => ({ default: DeckColumn })));
const LazyHeaderActions = lazy(() =>
  loadDeckPanels().then(({ DeckColumnHeaderActions }) => ({ default: DeckColumnHeaderActions })),
);
const LazyAddPanel = lazy(() =>
  loadDeckPanels().then(({ DeckAddPanel }) => ({ default: DeckAddPanel })),
);

export function DeckColumn({ panelId }: { panelId: string }) {
  return (
    <Suspense fallback={<Screen scroll="auto">{toElement(FeedSkeleton())}</Screen>}>
      <LazyColumn panelId={panelId} />
    </Suspense>
  );
}

export function DeckColumnHeaderActions({ panelId }: { panelId: string }) {
  return (
    <ErrorBoundary fallback={null} onError={reportBoundaryError}>
      <Suspense fallback={null}>
        <LazyHeaderActions panelId={panelId} />
      </Suspense>
    </ErrorBoundary>
  );
}

export function DeckAddPanel() {
  return (
    <ErrorBoundary fallback={null} onError={reportBoundaryError}>
      <Suspense fallback={null}>
        <LazyAddPanel />
      </Suspense>
    </ErrorBoundary>
  );
}
