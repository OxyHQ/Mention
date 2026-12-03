import type { FeedType, TopicContextStatDetail } from '@mention/shared-types';
import { Button } from '@oxy.so/bloom/button';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen } from '@oxy.so/bloom/screen';
import { useQuery } from '@tanstack/react-query';
import { useMemo, type ReactElement } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Feed from '@/components/Feed/Feed';
import { FeedSkeleton } from '@/components/loading/ContentSkeleton';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { topicContextService } from '@/services/topicContextService';
import { TopicStatHeader } from './TopicStatHeader';
import { TopicStatReports } from './TopicStatReports';

/** Pages of the source accounts that can be opened where they are published. */
function SourceAccountLinks({ detail }: { detail: TopicContextStatDetail }) {
  const { t } = useTranslation();
  const accounts = detail.sourceAccounts.filter((account) => account.url);
  if (accounts.length === 0) return null;
  return (
    <View className="gap-1 px-4 pb-3" testID="topic-stat-accounts">
      <Text role="heading" aria-level={2} className="text-foreground text-base font-semibold">
        {t('topicContext.stat.accounts')}
      </Text>
      <View className="flex-row flex-wrap gap-x-3">
        {accounts.map((account) => (
          <Button
            key={`${account.platform}:${account.handle}`}
            href={account.url}
            target="_blank"
            size="sm"
            appearance="plain"
          >
            {account.handle}
          </Button>
        ))}
      </View>
    </View>
  );
}

function StatBody({ detail }: { detail: TopicContextStatDetail }) {
  const { t } = useTranslation();
  const filters = useMemo(
    () => ({ topicContextId: detail.topicId, topicContextStatId: detail.id }),
    [detail.topicId, detail.id],
  );

  const aboveFeed: ReactElement = (
    <View>
      <TopicStatHeader detail={detail} />
      {detail.hasReports ? <TopicStatReports topicId={detail.topicId} statId={detail.id} /> : null}
      <SourceAccountLinks detail={detail} />
      {detail.feedDescriptor ? (
        <Text
          role="heading"
          aria-level={2}
          className="text-foreground px-4 pb-1 text-base font-semibold"
        >
          {t('topicContext.stat.posts')}
        </Text>
      ) : null}
    </View>
  );

  if (detail.feedDescriptor) {
    return (
      <Feed
        type={'posts' as FeedType}
        filters={filters}
        hideHeader
        listHeaderComponent={aboveFeed}
      />
    );
  }
  return (
    <View>
      {aboveFeed}
      <Text className="text-muted-foreground px-4 py-3 text-sm" testID="topic-stat-no-posts">
        {t('topicContext.stat.noPosts')}
      </Text>
    </View>
  );
}

/**
 * The screen behind a stat of a topic context card: the figure's attribution,
 * the latest reports of its official sources, and the posts its source accounts
 * published. Composed from the app's own feed and links; nothing is ranked.
 */
export function TopicStatScreen({ topicId, statId }: { topicId: string; statId: string }) {
  const { t, i18n } = useTranslation();
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: publicQueryKeys.topicContextStat(topicId, statId, i18n.language),
    queryFn: () => topicContextService.statDetail(topicId, statId, i18n.language),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  return (
    <Screen
      scroll="auto"
      header={
        <PageHeader
          title={t('topicContext.label')}
          backLabel={t('common.back', { defaultValue: 'Back' })}
        />
      }
    >
      {isPending ? (
        <FeedSkeleton />
      ) : isError || !data ? (
        <View className="items-start gap-3 px-4 py-6" testID="topic-stat-unavailable">
          <Text className="text-foreground text-base">{t('topicContext.stat.unavailable')}</Text>
          <Button tone="neutral" onPress={() => void refetch()}>
            {t('common.retry', { defaultValue: 'Try again' })}
          </Button>
        </View>
      ) : (
        <StatBody detail={data} />
      )}
    </Screen>
  );
}
