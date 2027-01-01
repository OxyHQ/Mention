import { InsightsSkeleton } from '@/components/loading/ContentSkeleton';
import { lazy, Suspense } from 'react';
import type { InsightsViewProps } from './InsightsView';
import type { WeeklyRecapContentProps } from './WeeklyRecapContent';

const loadInsights = () => import('./insightsScreens');
const InsightsView = lazy(() =>
  loadInsights().then(({ InsightsView }) => ({ default: InsightsView })),
);
const WeeklyRecapContent = lazy(() =>
  loadInsights().then(({ WeeklyRecapContent }) => ({ default: WeeklyRecapContent })),
);
// Both callers already supply the Suspense fallback for their sheet.
export const LazyPostInsightsSheet = lazy(() =>
  loadInsights().then(({ PostInsightsSheet }) => ({ default: PostInsightsSheet })),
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
