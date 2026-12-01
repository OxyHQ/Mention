import { useScreenBack } from '@oxy.so/bloom/screen';
import { FormSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import { SupervisedFeatureGate } from '@/components/SupervisedFeatureGate';
import { View } from 'react-native';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import { useLocalSearchParams } from '@/lib/navigation/router';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';

import { customFeedsService } from '@/services/customFeedsService';
import FeedBuilder from '@/components/feeds/LazyFeedBuilder';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { toElement } from '@oxy.so/bloom-language/core';

/**
 * Edit an existing custom feed (owner only). Loads the feed, re-verifies
 * ownership (the detail-screen Edit entry point already gates on it), and hands
 * the stored definition to the shared {@link FeedBuilder}.
 */
function EditFeedScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const feedId = Array.isArray(id) ? (id[0] ?? '') : (id ?? '');
  const { t } = useTranslation();
  const back = useScreenBack();
  const { user, isAuthResolved, canUsePrivateApi } = useAuth();

  const {
    data: feed,
    isError,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: viewerQueryKeys.customFeed(user?.id, feedId),
    enabled: Boolean(feedId) && canUsePrivateApi,
    queryFn: () => customFeedsService.get(feedId),
  });

  const notReady = !isAuthResolved || (canUsePrivateApi && isLoading);
  const isOwner = Boolean(user?.id && feed?.ownerOxyUserId === user.id);

  if (notReady) {
    return (
      <View className="flex-1">
        <PageHeader
          title={t('feeds.builder.editTitle')}
          onBack={back}
          backLabel={t('common.back', { defaultValue: 'Back' })}
        />
        {toElement(FormSkeleton())}
      </View>
    );
  }

  if (!feed || !isOwner) {
    return (
      <View className="flex-1">
        <PageHeader
          title={t('feeds.builder.editTitle')}
          onBack={back}
          backLabel={t('common.back', { defaultValue: 'Back' })}
        />
        <View className="flex-1 items-center justify-center px-8">
          {isError
            ? toElement(
                EmptyState({
                  error: {
                    title: t('common.error'),
                    message: t('common.tryAgain', { defaultValue: 'Please try again.' }),
                    onRetry: async () => {
                      await refetch();
                    },
                  },
                }),
              )
            : toElement(
                EmptyState({
                  illustration: 'privacy',
                  title: t('feeds.builder.notAllowed', {
                    defaultValue: "You can't edit this feed.",
                  }),
                }),
              )}
        </View>
      </View>
    );
  }

  return <FeedBuilder feedId={feedId} initialFeed={feed} />;
}

export default function AvailableEditFeedScreen() {
  return (
    <SupervisedFeatureGate>
      <EditFeedScreen />
    </SupervisedFeatureGate>
  );
}
