import { FeedSkeleton } from '@/components/loading/ContentSkeleton';
import { memo } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';

interface FeedFooterProps {
  hasMore: boolean;
  isLoadingMore: boolean;
  hasItems: boolean;
  /** The next page failed to load; rows on screen are kept and the reader can ask again. */
  loadFailed?: boolean;
  onRetryLoadMore?: () => void;
  /**
   * The feed loads its next page when asked, not when its end is reached (a
   * minor's account, oxy ADR 0068): offer the page instead of fetching it.
   */
  loadOnRequest?: boolean;
  /** A home timeline has been read to its end: say so, instead of just stopping. */
  caughtUp?: boolean;
}

/**
 * Feed footer component
 * Displays loading indicator when loading more items
 * Offers to load again when the next page failed, so a failed page is not a
 * feed that silently ends
 * Offers the next page on a feed that loads on request
 * Says "you're all caught up" at the end of a home timeline
 */
export const FeedFooter = memo<FeedFooterProps>(
  ({ hasMore, isLoadingMore, hasItems, loadFailed, onRetryLoadMore, loadOnRequest, caughtUp }) => {
    const { t } = useTranslation();

    if (loadFailed && hasMore && hasItems && onRetryLoadMore) {
      return (
        <View className="items-center py-4">
          <Button appearance="subtle" tone="neutral" onPress={onRetryLoadMore}>
            {t('common.loadMore')}
          </Button>
        </View>
      );
    }

    if (loadOnRequest && hasMore && hasItems && !isLoadingMore && onRetryLoadMore) {
      return (
        <View className="items-center py-4">
          <Button appearance="subtle" tone="neutral" onPress={onRetryLoadMore}>
            {t('common.loadMore')}
          </Button>
        </View>
      );
    }

    if (caughtUp && hasItems && !hasMore) {
      return (
        <View className="items-center py-6 px-5">
          <Text className="text-muted-foreground text-[15px] text-center">
            {t('feed.caughtUp')}
          </Text>
        </View>
      );
    }

    if (!hasMore || !isLoadingMore) return null;
    if (!hasItems) return null;

    return <FeedSkeleton count={2} />;
  },
);

FeedFooter.displayName = 'FeedFooter';
