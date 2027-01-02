import type { FeedType, TopicContextStatDetail } from '@mention/shared-types';
import { Button } from '@oxy.so/bloom/button';
import { Dialog } from '@oxy.so/bloom/dialog';
import { EmptyState } from '@oxy.so/bloom/empty-state';
import { OxyInformation } from '@oxy.so/bloom/icons/OxyInformation';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { MentionTextLink } from '@/components/common/LinkifiedText';
import Feed from '@/components/Feed/Feed';
import { FeedSkeleton } from '@/components/loading/ContentSkeleton';
import { useTopicContextQuery } from '@/hooks/useTopicContext';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { topicContextService } from '@/services/topicContextService';
import { coverageForStat } from './statCoverage';
import { TopicStatHeader } from './TopicStatHeader';
import { isTopicId, statTrend, topicForStat } from './topicStatHref';
import { TopicStatReports } from './TopicStatReports';

function SourceAccountLinks({
  detail,
  compact = false,
}: {
  detail: TopicContextStatDetail;
  compact?: boolean;
}) {
  if (detail.sourceAccounts.length === 0) return null;
  return (
    <View
      className="flex-row flex-wrap gap-x-3 gap-y-1"
      testID={compact ? 'topic-stat-attribution' : 'topic-stat-accounts'}
    >
      {detail.sourceAccounts.map(({ platform, handle }) => (
        <Text key={`${platform}:${handle}`} className="max-w-full text-sm">
          <MentionTextLink
            destination={handle}
            label={`@${compact && platform === 'x' ? handle.replace(/@x\.com$/i, '') : handle}`}
          />
        </Text>
      ))}
    </View>
  );
}

function StatBody({ detail }: { detail: TopicContextStatDetail }) {
  const { t } = useTranslation();
  // Only the exact account timeline for this stat can be considered official.
  // Never forward an arbitrary descriptor or broaden a statistic to its parent trend.
  const official = `topicstat|${detail.topicId}|${detail.id}`;
  const coverage = coverageForStat(detail.topicId, detail.id);
  const related = detail.feedDescriptor == null ? coverage : undefined;
  const descriptor = detail.feedDescriptor === official ? official : related?.type;
  const header = (
    <View>
      <TopicStatHeader detail={detail} />
      {detail.sourceAccounts.length > 0 ? (
        <View className="px-4 pb-3">
          <SourceAccountLinks detail={detail} compact />
        </View>
      ) : null}
      {related ? (
        <Text
          role="heading"
          aria-level={2}
          className="text-foreground px-4 pb-1 text-base font-semibold"
        >
          {t('topicContext.stat.relatedPosts')}
        </Text>
      ) : null}
    </View>
  );

  if (descriptor) {
    return (
      <Feed
        type={descriptor as FeedType}
        postFilter={coverage?.postFilter}
        emptyMessage={t(related ? 'topicContext.stat.noMatches' : 'topicContext.stat.noPosts')}
        hideHeader
        listHeaderComponent={header}
      />
    );
  }
  return (
    <ScreenScrollView>
      {header}
      <Text className="text-muted-foreground px-4 py-3 text-sm" testID="topic-stat-no-posts">
        {t('topicContext.stat.noPosts')}
      </Text>
    </ScreenScrollView>
  );
}

type StatRoute = { statId: string } & (
  | { trend: string; topicId?: never }
  | { topicId: string; trend?: never }
);

export function TopicStatScreen(route: StatRoute) {
  const { t, i18n } = useTranslation();
  const { statId } = route;
  const [sourcesFor, setSourcesFor] = useState<string>();
  const trend = isTopicId(statId) ? statTrend(route.trend) : undefined;
  const notices = useTopicContextQuery({ surface: 'trend', query: trend });
  const context = trend && notices.data ? topicForStat(notices.data, statId) : undefined;
  const topicId = route.topicId ?? context?.id ?? '';
  const valid = isTopicId(topicId) && isTopicId(statId);
  const stat = useQuery({
    queryKey: publicQueryKeys.topicContextStat(topicId, statId, i18n.language),
    queryFn: ({ signal }) => topicContextService.statDetail(topicId, statId, i18n.language, signal),
    enabled: valid,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const pending = (trend && notices.isPending) || (valid && stat.isPending);
  const detail =
    valid && stat.data?.topicId === topicId && stat.data.id === statId ? stat.data : undefined;
  const retry = valid ? stat.refetch : trend ? notices.refetch : undefined;
  const hasSources = detail && (detail.hasReports || detail.sourceAccounts.length > 0);
  const sourcesTitle = t('topicContext.stat.sources');
  const sourceKey = `${topicId}:${statId}`;

  return (
    <Screen
      scroll="auto"
      header={
        <PageHeader
          title={t('topicContext.label')}
          backLabel={t('common.back', { defaultValue: 'Back' })}
          actions={
            hasSources ? (
              <Button
                iconOnly
                appearance="outline"
                tone="neutral"
                testID="topic-stat-sources"
                leadingIcon={OxyInformation}
                accessibilityLabel={sourcesTitle}
                onPress={() => setSourcesFor(sourceKey)}
              />
            ) : undefined
          }
        />
      }
    >
      {pending ? (
        <FeedSkeleton />
      ) : detail ? (
        <StatBody key={sourceKey} detail={detail} />
      ) : (
        <EmptyState
          variant="compact"
          testID="topic-stat-unavailable"
          title={t('topicContext.stat.unavailable')}
          action={
            retry
              ? {
                  label: t('common.retry', { defaultValue: 'Try again' }),
                  onPress: () => void retry(),
                }
              : undefined
          }
        />
      )}
      {hasSources && sourcesFor === sourceKey ? (
        <Dialog
          open
          header={{ title: sourcesTitle, largeTitle: false, showClose: true }}
          label={sourcesTitle}
          onClose={() => setSourcesFor(undefined)}
        >
          {detail.sourceAccounts.length > 0 ? (
            <View className="gap-1 pb-3">
              <Text
                role="heading"
                aria-level={2}
                className="text-foreground text-base font-semibold"
              >
                {t('topicContext.stat.accounts')}
              </Text>
              <SourceAccountLinks detail={detail} />
            </View>
          ) : null}
          {detail.hasReports ? <TopicStatReports topicId={topicId} statId={statId} /> : null}
        </Dialog>
      ) : null}
    </Screen>
  );
}
