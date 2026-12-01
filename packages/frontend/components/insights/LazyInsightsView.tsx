import { InsightsSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import { lazy, Suspense } from 'react';
import type { InsightsViewProps } from './InsightsView';
import { loadInsightsView } from './loadInsightsScreens';
import { toElement } from '@oxy.so/bloom-language/core';

// The insights dashboard is served by two routes, `/insights` and
// `/c/<handle>/insights`. Each route is its own async chunk, so a static import
// from both would make Metro share the dashboard between them and hoist it into
// `__common`, which every page load downloads (13.8 KB of startup JavaScript).
// Both routes render through this one boundary instead, so the dashboard is a
// single chunk fetched when someone opens it.
// The chunk is the insights one, shared with the post insights sheet and the
// weekly recap so the chart cards they all draw with stay out of `__common`.
const InsightsView = lazy(loadInsightsView);

export default function LazyInsightsView(props: InsightsViewProps) {
  return (
    <Suspense fallback={toElement(InsightsSkeleton())}>
      <InsightsView {...props} />
    </Suspense>
  );
}
