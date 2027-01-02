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
import { TopicStatHeader } from './TopicStatHeader';
import { isTopicId, statTrend, topicForStat } from './topicStatHref';
import { TopicStatReports } from './TopicStatReports';

/** The Mention profiles of the source accounts. */
function SourceAccountLinks({ detail }: { detail: TopicContextStatDetail }) {
  const { t } = useTranslation();
  if (detail.sourceAccounts.length === 0) return null;
  return (
    <View className="gap-1 pb-3" testID="topic-stat-accounts">
      <Text role="heading" aria-level={2} className="text-foreground text-base font-semibold">
        {t('topicContext.stat.accounts')}
      </Text>
      <View className="flex-row flex-wrap gap-x-3">
        {detail.sourceAccounts.map(({ platform, handle }) => (
          <Text key={`${platform}:${handle}`} className="max-w-full text-sm">
            <MentionTextLink destination={handle} label={`@${handle}`} />
          </Text>
        ))}
      </View>
    </View>
  );
}

function StatBody({ detail, trend }: { detail: TopicContextStatDetail; trend?: string }) {
  const { t } = useTranslation();
  // Never forward a descriptor from a public response into a viewer-specific
  // timeline. Only fall back to the active trend when the descriptor is absent.
  const official = `topicstat|${detail.topicId}|${detail.id}`;
  const related = trend && detail.feedDescriptor == null;
  const descriptor =
    detail.feedDescriptor === official ? official : related ? `trend|${trend}` : null;
  const header = (
    <View>
      <TopicStatHeader detail={detail} />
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
    return <Feed type={descriptor as FeedType} hideHeader listHeaderComponent={header} />;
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
        <StatBody detail={detail} trend={trend} />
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
          title={sourcesTitle}
          label={sourcesTitle}
          onClose={() => setSourcesFor(undefined)}
        >
          <SourceAccountLinks detail={detail} />
          {detail.hasReports ? <TopicStatReports topicId={topicId} statId={statId} /> : null}
        </Dialog>
      ) : null}
    </Screen>
  );
}
