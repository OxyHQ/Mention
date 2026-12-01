import { FeedSkeleton } from '@/components/loading/ContentSkeleton';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button as LButton, RawText, Text as LText, VStack, toElement } from '@oxy.so/bloom-language';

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
      return toElement(VStack(LButton(LText(t('common.loadMore'))).style('subtle').tint('neutral').onPress(onRetryLoadMore)).padding('vertical', 'lg').align('center'));
    }

    if (loadOnRequest && hasMore && hasItems && !isLoadingMore && onRetryLoadMore) {
      return toElement(VStack(LButton(LText(t('common.loadMore'))).style('subtle').tint('neutral').onPress(onRetryLoadMore)).padding('vertical', 'lg').align('center'));
    }

    if (caughtUp && hasItems && !hasMore) {
      return toElement(VStack(RawText(t('feed.caughtUp')).foreground('muted').font('md').textAlign('center')).padding('vertical', '2xl').padding('horizontal', 'xl').align('center'));
    }

    if (!hasMore || !isLoadingMore) return null;
    if (!hasItems) return null;

    return <FeedSkeleton count={2} />;
  },
);

FeedFooter.displayName = 'FeedFooter';
