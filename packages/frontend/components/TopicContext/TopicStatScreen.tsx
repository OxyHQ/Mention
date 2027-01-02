import type { FeedType, TopicContextStatDetail } from '@mention/shared-types';
import { Button } from '@oxy.so/bloom/button';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { MentionTextLink } from '@/components/common/LinkifiedText';
import Feed from '@/components/Feed/Feed';
import { FeedSkeleton } from '@/components/loading/ContentSkeleton';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { topicContextService } from '@/services/topicContextService';
import { TopicStatHeader } from './TopicStatHeader';
import { isTopicId } from './topicStatHref';
import { TopicStatReports } from './TopicStatReports';

/** The Mention profiles of the source accounts. */
function SourceAccountLinks({ detail }: { detail: TopicContextStatDetail }) {
  const { t } = useTranslation();
  if (detail.sourceAccounts.length === 0) return null;
  return (
    <View className="gap-1 px-4 pb-3" testID="topic-stat-accounts">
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

function StatBody({ detail }: { detail: TopicContextStatDetail }) {
  const { t } = useTranslation();
  // The API omits the descriptor if none of the official accounts is readable.
  // Never let this public response switch to a viewer-relative feed.
  const hasPosts = detail.feedDescriptor === `topicstat|${detail.topicId}|${detail.id}`;

  const aboveFeed: ReactElement = (
    <View>
      <TopicStatHeader detail={detail} />
      {detail.hasReports ? <TopicStatReports topicId={detail.topicId} statId={detail.id} /> : null}
      <SourceAccountLinks detail={detail} />
      {hasPosts ? (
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

  if (hasPosts) {
    return (
      <Feed type={detail.feedDescriptor as FeedType} hideHeader listHeaderComponent={aboveFeed} />
    );
  }
  return (
    <ScreenScrollView>
      {aboveFeed}
      <Text className="text-muted-foreground px-4 py-3 text-sm" testID="topic-stat-no-posts">
        {t('topicContext.stat.noPosts')}
      </Text>
    </ScreenScrollView>
  );
}

/**
 * The screen behind a stat of a topic context card: the figure's attribution,
 * the latest reports of its official sources, and the posts its source accounts
 * published. Composed from the app's own feed and links; nothing is ranked.
 */
export function TopicStatScreen({ topicId, statId }: { topicId: string; statId: string }) {
  const { t, i18n } = useTranslation();
  const valid = isTopicId(topicId) && isTopicId(statId);
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: publicQueryKeys.topicContextStat(topicId, statId, i18n.language),
    queryFn: ({ signal }) => topicContextService.statDetail(topicId, statId, i18n.language, signal),
    enabled: valid,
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
      {valid && isPending ? (
        <FeedSkeleton />
      ) : !valid || isError || !data || data.topicId !== topicId || data.id !== statId ? (
        <View className="items-start gap-3 px-4 py-6" testID="topic-stat-unavailable">
          <Text className="text-foreground text-base">{t('topicContext.stat.unavailable')}</Text>
          {valid ? (
            <Button tone="neutral" onPress={() => void refetch()}>
              {t('common.retry', { defaultValue: 'Try again' })}
            </Button>
          ) : null}
        </View>
      ) : (
        <StatBody detail={data} />
      )}
    </Screen>
  );
}
