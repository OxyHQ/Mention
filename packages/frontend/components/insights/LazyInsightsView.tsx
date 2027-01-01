import { InsightsSkeleton } from '@/components/loading/ContentSkeleton';
import { lazy, Suspense } from 'react';
import { loadInsightsScreens } from './loadInsightsScreens';
import type { InsightsViewProps } from './InsightsView';
import type { WeeklyRecapContentProps } from './WeeklyRecapContent';

const InsightsView = lazy(() =>
  loadInsightsScreens().then(({ InsightsView }) => ({ default: InsightsView })),
);
const WeeklyRecapContent = lazy(() =>
  loadInsightsScreens().then(({ WeeklyRecapContent }) => ({ default: WeeklyRecapContent })),
);
// Both callers already supply the Suspense fallback for their sheet.
export const LazyPostInsightsSheet = lazy(() =>
  loadInsightsScreens().then(({ PostInsightsSheet }) => ({ default: PostInsightsSheet })),
);

export function LazyWeeklyRecapContent(props: WeeklyRecapContentProps) {
  return (
    <Suspense fallback={<InsightsSkeleton />}>
      <WeeklyRecapContent {...props} />
    </Suspense>
  );
}

export default function LazyInsightsView(props: InsightsViewProps) {
  return (
    <Suspense fallback={<InsightsSkeleton />}>
      <InsightsView {...props} />
    </Suspense>
  );
}
