import { commerceService } from '@/services/commerceService';
import { usePostSelector } from '@/stores/postsStore';
import { InsightsSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import type React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { Text } from 'react-native';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Button } from '@oxy.so/bloom/button';
import {
  BarListCard,
  ChartCardSurface,
  ChartHeadline,
  ChartStatTiles,
} from '@oxy.so/bloom/chart-cards';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';
import { insightsService } from '@/services/insightsService';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import { formatCompactNumber } from '@/utils/formatNumber';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { toElement } from '@oxy.so/bloom-language/core';

interface PostInsightsSheetProps {
  postId: string | null;
  onClose: () => void;
}

const PostInsightsSheet: React.FC<PostInsightsSheetProps> = ({ postId, onClose }) => {
  const { t } = useTranslation();

  const { user, canUsePrivateApi } = useAuth();

  // Insights are the owner's own private analytics, so the key carries the
  // viewer: a cold boot that resolves a session 5-25s after mount changes the
  // key and refetches, rather than caching whatever the anonymous attempt got.
  const { data: insights, isLoading } = useQuery({
    queryKey: viewerQueryKeys.postInsights(user?.id, postId ?? ''),
    queryFn: () => insightsService.getPostInsights(postId ?? ''),
    enabled: canUsePrivateApi && Boolean(postId),
    staleTime: 60_000,
  });

  const cachedPost = usePostSelector(postId ?? undefined);
  const hasCommerce = Boolean(
    cachedPost?.content?.attachments?.some((item) => item.type === 'commerce'),
  );
  const commerce = useQuery({
    queryKey: viewerQueryKeys.commerceMetrics(user?.id, 'posts', postId),
    queryFn: () => commerceService.metrics('posts', postId ?? ''),
    enabled: canUsePrivateApi && Boolean(postId) && hasCommerce,
    staleTime: 60_000,
  });

  const headerEl = (
    <PageHeader
      title={t('insights.post.title')}
      safeArea={false}
      onBack={null}
      actions={
        <Button
          appearance="subtle"
          tone="neutral"
          iconOnly
          leadingIcon={RiCloseLine}
          accessibilityLabel={t('common.close', { defaultValue: 'Close' })}
          onPress={onClose}
        />
      }
    />
  );

  return (
    <Screen scroll="auto" header={headerEl} testID="post-insights-screen">
      <ScreenScrollView
        contentView
        contentContainerStyle={{ gap: 16, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24 }}
      >
        {isLoading ? (
          toElement(InsightsSkeleton())
        ) : !insights ? (
          toElement(
            EmptyState({
              title: t('insights.post.noInsightsAvailable'),
              illustration: 'insights',
              compact: true,
            }),
          )
        ) : (
          <>
            {commerce.data ? (
              <ChartCardSurface height="auto" testID="post-commerce-insights">
                <Text className="text-foreground font-semibold">
                  {t('commerce.shop', { defaultValue: 'Shop' })}
                </Text>
                <Text className="text-muted-foreground">
                  {commerce.data.suppressed
                    ? t('commerce.metricsSuppressed', {
                        defaultValue:
                          'Activity totals appear after at least {{count}} opens in the last 30 days.',
                        count: commerce.data.minimumOpens,
                      })
                    : t('commerce.metricsSummary', {
                        defaultValue:
                          'Last 30 days: {{opens}} opens · {{handoffs}} visits to Mercaria. Counts are interactions, not unique visitors or sales.',
                        opens: commerce.data.opens,
                        handoffs: commerce.data.handoffs,
                      })}
                </Text>
              </ChartCardSurface>
            ) : null}
            <ChartCardSurface height="auto" testID="post-insights-summary">
              <ChartHeadline
                label={t('insights.post.views')}
                value={insights.stats.views}
                format={formatCompactNumber}
              />
              <ChartStatTiles
                items={[
                  {
                    label: t('insights.post.engagementRate'),
                    value: `${insights.engagement.engagementRate.toFixed(1)}%`,
                  },
                  {
                    label: t('insights.post.interactions'),
                    value: formatCompactNumber(insights.engagement.totalInteractions),
                  },
                  ...(insights.engagement.reach > 0
                    ? [
                        {
                          label: t('insights.post.reach'),
                          value: formatCompactNumber(insights.engagement.reach),
                        },
                      ]
                    : []),
                ]}
              />
            </ChartCardSurface>
            <BarListCard
              testID="post-insights-interactions"
              title={t('insights.post.interactions')}
              metricLabel={t('insights.post.interactions')}
              metric="value"
              showShares
              format={formatCompactNumber}
              items={[
                { label: t('insights.post.likes'), value: insights.stats.likes },
                { label: t('insights.post.replies'), value: insights.stats.replies },
                { label: t('insights.post.reposts'), value: insights.stats.boosts },
                { label: t('insights.post.shares'), value: insights.stats.shares },
                { label: t('insights.post.quotes'), value: insights.stats.quotes },
              ]}
            />
          </>
        )}
      </ScreenScrollView>
    </Screen>
  );
};

export default PostInsightsSheet;
