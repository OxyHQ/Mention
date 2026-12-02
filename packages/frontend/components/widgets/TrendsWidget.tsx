import { Button } from '@oxy.so/bloom/button';
import { useCallback, useEffect, useMemo, type ReactNode } from 'react';
import { View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { Text } from '@oxy.so/bloom/typography';
import { useTheme } from '@oxy.so/bloom/theme';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { useTranslation } from 'react-i18next';
import { useRouter } from '@/lib/navigation/router';
import { BaseWidget } from './BaseWidget.bloom';
import { useTrendsStore } from '@/stores/trendsStore';
import type { TrendEventSurface } from '@mention/shared-types';
import type { Trend } from '@/interfaces/Trend';
import { useTrendNavigation } from '@/hooks/useTrendNavigation';
import { useTrendItemMenu } from '@/hooks/useTrendItemMenu';
import { TrendItemRow, TrendItemRowSkeleton } from '@/components/trending/TrendItemRow';
import { toElement } from '@oxy.so/bloom-language/core';

const MAX_TRENDS_DISPLAYED = 5;
/** Height of the small plain "Show more" button (Bloom `Button size="small"`). */
const SHOW_MORE_HEIGHT = 32;
const TRENDING_ROUTE = '/explore/trending';

interface TrendsWidgetProps {
  variant?: 'card' | 'inline';
  divider?: boolean;
  showAvatars?: boolean;
  surface?: TrendEventSurface;
  empty?: ReactNode;
  renderError?: (retry: () => void) => ReactNode;
}

export function TrendsWidget({
  variant = 'card',
  divider,
  showAvatars,
  surface = 'widget',
  empty,
  renderError,
}: TrendsWidgetProps) {
  const { t } = useTranslation();
  const {
    trends,
    summary,
    hasFetched,
    error,
    hiddenTrendIds,
    fetchTrends,
    startPolling,
    stopPolling,
  } = useTrendsStore(
    useShallow((state) => ({
      trends: state.trends,
      summary: state.summary,
      hasFetched: state.hasFetched,
      error: state.error,
      hiddenTrendIds: state.hiddenTrendIds,
      fetchTrends: state.fetchTrends,
      startPolling: state.startPolling,
      stopPolling: state.stopPolling,
    })),
  );
  const router = useRouter();
  const theme = useTheme();
  const getTrendMenuActions = useTrendItemMenu();

  useEffect(() => {
    const subscriptionId = startPolling();
    return () => stopPolling(subscriptionId);
  }, [startPolling, stopPolling]);

  const { navigateToTrend } = useTrendNavigation();

  const visibleTrends = useMemo(
    () =>
      trends.filter((trend) => !hiddenTrendIds.includes(trend.id)).slice(0, MAX_TRENDS_DISPLAYED),
    [trends, hiddenTrendIds],
  );

  const handleMorePress = useCallback(() => {
    router.push(TRENDING_ROUTE);
  }, [router]);

  // The rendered position travels with the press so the metric can say WHERE in
  // the widget readers actually press — `visibleTrends` is already filtered and
  // capped, so this is the position the reader saw, not the batch-wide rank.
  const handleTrendPress = useCallback(
    (trend: Trend) => {
      const position = visibleTrends.findIndex((candidate) => candidate.id === trend.id);
      navigateToTrend(trend, surface, position >= 0 ? position + 1 : undefined);
    },
    [navigateToTrend, surface, visibleTrends],
  );

  const hasSettled = hasFetched || error !== null;
  if (hasSettled && visibleTrends.length === 0) {
    return error ? (renderError?.(() => void fetchTrends()) ?? null) : (empty ?? null);
  }

  // The placeholder has the loaded list's shape — the same five rows and the
  // "Show more" button below them — so the widgets under this one stay put
  // when the trends arrive.
  const content = !hasSettled ? (
    <View className="gap-2">
      <View>
        {Array.from({ length: MAX_TRENDS_DISPLAYED }).map((_, i) => (
          <TrendItemRowSkeleton key={i} showBorder={i < MAX_TRENDS_DISPLAYED - 1} />
        ))}
      </View>
      <Skeleton.Box width={88} height={SHOW_MORE_HEIGHT} borderRadius={SHOW_MORE_HEIGHT / 2} />
    </View>
  ) : (
    <View className="gap-2">
      <View>
        {summary ? (
          <Text
            variant="caption-1-regular"
            style={{ marginBottom: 4, color: theme.colors.textSecondary }}
            numberOfLines={2}
          >
            {summary}
          </Text>
        ) : null}
        {visibleTrends.map((trend: Trend, index: number) => {
          const isLast = index === visibleTrends.length - 1;
          return (
            <TrendItemRow
              key={trend.id}
              trend={trend}
              // Position in what the reader actually sees — this list is capped
              // at five and has the hidden trends filtered out of it, so the
              // batch-wide `trend.rank` would show gaps here.
              ordinal={index + 1}
              onPress={handleTrendPress}
              getMenuActions={getTrendMenuActions}
              showBorder={!isLast}
              showAvatars={showAvatars}
            />
          );
        })}
      </View>
      <Button
        appearance="plain"
        size="sm"
        onPress={handleMorePress}
        style={{ alignSelf: 'flex-start' }}
      >
        Show more
      </Button>
    </View>
  );

  if (variant === 'inline') {
    return (
      <View className="px-4 pt-3 pb-2 border-b border-border">
        <Text variant="title-3-bold" accessibilityRole="header" className="mb-1">
          {t('discovery.trending')}
        </Text>
        {content}
      </View>
    );
  }

  return toElement(BaseWidget({ children: content, title: t('discovery.trending'), divider }));
}
