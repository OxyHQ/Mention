import { FeedSkeleton } from '@/components/loading/ContentSkeleton';
import { memo } from 'react';
import { View, Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { FeedType } from '@mention/shared-types';
import type { FeedFailureKind } from '@/utils/feedRetry';
import { EmptyState } from '@/components/common/EmptyState';
import type { EmptyStateStickerName } from '@/lib/stickers';

interface FeedEmptyStateProps {
  isLoading: boolean;
  error: string | null;
  /**
   * What kind of failure `error` was. Only `offline` changes what the reader
   * is told — retrying is futile until the connection is back, and they are
   * the one who can fix it. Everything else reads as a passing hiccup.
   */
  errorKind?: FeedFailureKind | null;
  hasItems: boolean;
  type: FeedType;
  onRetry?: () => Promise<void>;
  /**
   * True while a federated profile feed is still populating in the background
   * (auto-refetching). Shows a loading state instead of the empty placeholder.
   */
  pending?: boolean;
  /** A `replies` feed that is one thread's replies, not a profile's Replies tab. */
  isThread?: boolean;
}

/**
 * Feed empty state component
 * Handles loading, error, and empty states
 */
export const FeedEmptyState = memo<FeedEmptyStateProps>(
  ({ isLoading, error, errorKind, hasItems, type, onRetry, pending, isThread }) => {
    const { t } = useTranslation();
    if (isLoading || pending)
      return (
        <View className="w-full gap-3">
          <FeedSkeleton />
          {pending && (
            <Text className="text-muted-foreground text-sm">
              {t('feed.loadingPosts', { defaultValue: 'Loading posts…' })}
            </Text>
          )}
        </View>
      );

    const hasError = !!error;
    const hasNoItems = !hasItems;

    // A feed that failed with nothing to show. By the time this renders the
    // read has already been retried and given up (`utils/feedRetry`), and
    // `isLoading` covered every attempt above — so a transient backend blip
    // never gets this far while a retry is still pending.
    //
    // Deliberately quiet: the title and the Try again button, with no
    // alarm-red icon disc, because "the server had a moment" is not the
    // reader's problem to solve. An OFFLINE device is the exception — that
    // one they can act on, so it keeps the connection icon and says so.
    if (hasError && hasNoItems && onRetry) {
      const isOffline = errorKind === 'offline';
      return (
        <EmptyState
          error={{
            title: t('feed.empty.title'),
            message: isOffline
              ? t('common.errors.offline', {
                  defaultValue: 'No connection. Check your network and try again.',
                })
              : t('feed.empty.message'),
            onRetry,
          }}
          sticker={isOffline ? 'offline' : undefined}
        />
      );
    }

    const copy = emptyCopyKeys(type, { isThread });
    return (
      <EmptyState
        title={t(copy.title)}
        subtitle={t(copy.subtitle)}
        sticker={emptySticker(type, { isThread })}
      />
    );
  },
);

FeedEmptyState.displayName = 'FeedEmptyState';

/**
 * Which catalogue sticker an empty feed shows, per kind of feed — chosen with
 * the same cases as {@link emptyCopyKeys}, so a feed's picture and its words agree.
 * Names resolve in `lib/stickers.ts`.
 */
export function emptySticker(
  type: FeedType,
  { isThread }: { isThread?: boolean } = {},
): EmptyStateStickerName {
  switch (type) {
    case 'posts':
      return 'profilePosts';
    case 'media':
      return 'profileMedia';
    case 'videos':
      return 'profileVideos';
    case 'replies':
      return isThread ? 'threadNoReplies' : 'profileReplies';
    case 'reposts':
      return 'profileBoosts';
    case 'mentions':
      return 'profileMentions';
    case 'likes':
      return 'profileLikes';
    case 'explore':
      return 'feedExplore';
    case 'for_you':
      return 'feedForYou';
    case 'hashtag':
      return 'feedHashtag';
    case 'custom':
      return 'feedCustom';
    case 'saved':
      return 'saved';
    default:
      return 'feedFollowing';
  }
}

/**
 * What an empty feed says, as ONE title and subtitle pair per kind of feed.
 *
 * The title used to be "No posts yet" for every feed and only the subtitle
 * varied, so a thread with no replies read "No posts yet" over "No replies yet.
 * Be the first to reply!" — two headlines contradicting each other, in English
 * only (OxyHQ/Mention#1140). Each pair is written together now, and translated.
 * A thread's replies and a profile's Replies tab are both `replies` feeds, and
 * only the thread can invite a reply.
 *
 * The pair is catalogue keys, which the view localizes: the words are chosen
 * here and drawn in the language the view is drawn in.
 */
export function emptyCopyKeys(
  type: FeedType,
  { isThread }: { isThread?: boolean } = {},
): { title: string; subtitle: string } {
  switch (type) {
    case 'posts':
      return {
        title: 'feed.emptyState.posts.title',
        subtitle: 'feed.emptyState.posts.subtitle',
      };
    case 'media':
      return {
        title: 'feed.emptyState.media.title',
        subtitle: 'feed.emptyState.media.subtitle',
      };
    case 'replies':
      return isThread
        ? {
            title: 'feed.emptyState.thread.title',
            subtitle: 'feed.emptyState.thread.subtitle',
          }
        : {
            title: 'feed.emptyState.replies.title',
            subtitle: 'feed.emptyState.replies.subtitle',
          };
    case 'reposts':
      return {
        title: 'feed.emptyState.reposts.title',
        subtitle: 'feed.emptyState.reposts.subtitle',
      };
    case 'mentions':
      return {
        title: 'feed.emptyState.mentions.title',
        subtitle: 'feed.emptyState.mentions.subtitle',
      };
    case 'likes':
      return {
        title: 'feed.emptyState.likes.title',
        subtitle: 'feed.emptyState.likes.subtitle',
      };
    case 'explore':
      return {
        title: 'feed.emptyState.explore.title',
        subtitle: 'feed.emptyState.explore.subtitle',
      };
    case 'for_you':
      return {
        title: 'feed.emptyState.forYou.title',
        subtitle: 'feed.emptyState.forYou.subtitle',
      };
    case 'custom':
      return {
        title: 'feed.emptyState.custom.title',
        subtitle: 'feed.emptyState.custom.subtitle',
      };
    case 'saved':
      return {
        title: 'feed.emptyState.saved.title',
        subtitle: 'feed.emptyState.saved.subtitle',
      };
    default:
      return {
        title: 'feed.emptyState.following.title',
        subtitle: 'feed.emptyState.following.subtitle',
      };
  }
}
