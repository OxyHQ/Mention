import { SignInEmptyState } from '@/components/common/SignInEmptyState.bloom';
import { InsightsSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { useAuth } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';
import type { HydratedPost } from '@mention/shared-types';
import { insightsService } from '@/services/insightsService';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { usePostsStore } from '@/stores/postsStore';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import {
  loadInsightsScreens,
  loadWeeklyRecapContent,
} from '@/components/insights/loadInsightsScreens';
import { lazy, Suspense, useEffect } from 'react';
import { toElement } from '@oxy.so/bloom-language/core';

// The recap draws with the chart cards, which load with every insights surface
// in one chunk (`components/insights/insightsScreens`), never at startup. The
// screen asks for that chunk when it mounts, alongside the recap's own data, so
// it is there by the time the data is.
const WeeklyRecapContent = lazy(loadWeeklyRecapContent);

export default function WeeklyRecapScreen() {
  const { t } = useTranslation();
  const { user, canUsePrivateApi, isPrivateApiPending } = useAuth();
  const getPostsByIds = usePostsStore((state) => state.getPostsByIds);
  useEffect(() => {
    loadInsightsScreens().catch(() => undefined);
  }, []);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: viewerQueryKeys.weeklyRecapPosts(user?.id),
    enabled: canUsePrivateApi,
    queryFn: async () => {
      // Use the API's actual period. Sparse daily rows cannot be split into
      // weeks by array position; the API doesn't provide prior-week post totals.
      const stats = await insightsService.getAccountInsights(7);
      const topPosts: HydratedPost[] = await getPostsByIds(
        stats.topPosts.slice(0, 5).map((post) => post.postId),
      ).catch(() => []);
      return { stats, topPosts };
    },
  });
  const { data: summary } = useQuery({
    queryKey: viewerQueryKeys.weeklyRecapSummary(user?.id),
    enabled: canUsePrivateApi,
    queryFn: () => insightsService.getWeeklySummary(),
    retry: false,
  });
  const content = data ? (
    <WeeklyRecapContent {...data} summary={summary?.summary ?? null} />
  ) : (
    toElement(
      EmptyState({ illustration: 'analytics', title: t('insights.weeklyRecap.noDataAvailable') }),
    )
  );
  return (
    <Screen
      header={
        <PageHeader
          title={t('insights.weeklyRecap.title')}
          backLabel={t('common.back', { defaultValue: 'Back' })}
        />
      }
    >
      {isPrivateApiPending || isLoading ? (
        <ScreenScrollView>{toElement(InsightsSkeleton())}</ScreenScrollView>
      ) : !canUsePrivateApi ? (
        toElement(
          SignInEmptyState({
            illustration: 'analytics',
            label: t('insights.signInRequired'),
            description: t('insights.signInRequiredDesc'),
          }),
        )
      ) : isError ? (
        toElement(
          EmptyState({
            error: {
              title: t('insights.unavailable.title', { defaultValue: 'Insights unavailable' }),
              message: t('insights.unavailable.message', {
                defaultValue: 'These insights could not be loaded. Please try again.',
              }),
              onRetry: async () => {
                await refetch();
              },
            },
          }),
        )
      ) : (
        <ScreenScrollView>
          <Suspense fallback={toElement(InsightsSkeleton())}>{content}</Suspense>
        </ScreenScrollView>
      )}
    </Screen>
  );
}
