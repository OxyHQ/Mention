import { useCallback, useEffect } from 'react';
import { useAuth } from '@oxy.so/services/ui/client';
import { usePostsStore, useUserFeedSelector } from '@/stores/postsStore';
import type { FeedItem } from '@/db';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { useAdvancePastEmptyPages } from '@/hooks/useAdvancePastEmptyPages';

const PROFILE_MEDIA_FEED_LIMIT = 50;
const PROFILE_POSTS_FEED_LIMIT = 60;
/** One empty list, so a grid with nothing to show keeps one `items` identity. */
const NO_ITEMS: FeedItem[] = [];

interface ProfileMediaFeedArgs {
  userId?: string;
  isPrivate?: boolean;
  isOwnProfile?: boolean;
  /**
   * Which author descriptor backs the grid: `media` for the Media tab,
   * `videos` for the Videos tab. Each is a real server-side filter
   * (`author|<id>|<filter>`) with its own cursor, so the Videos tab paginates
   * over videos rather than over a mixed pool it then discards most of.
   */
  filter?: 'media' | 'videos';
}

/**
 * Shared data source for the profile Media and Videos grids. Loads the user's
 * primary feed for the requested `filter`, transparently falling back to the
 * `posts` feed for media extraction when that feed resolves empty, and returns
 * the flattened item list both grids iterate. The two grids differ only in how
 * they turn these items into cells, so the feed plumbing lives here once.
 */
export function useProfileMediaFeed({
  userId,
  isPrivate,
  isOwnProfile,
  filter = 'media',
}: ProfileMediaFeedArgs) {
  const { user } = useAuth();
  const viewerId = user?.id;
  const fetchUserFeed = usePostsStore((s) => s.fetchUserFeed);
  const primaryFeed = useUserFeedSelector(userId || '', filter);
  const postsFeed = useUserFeedSelector(userId || '', 'posts');

  useEffect(() => {
    if (!userId || (isPrivate && !isOwnProfile)) return;

    fetchUserFeed(userId, { type: filter, limit: PROFILE_MEDIA_FEED_LIMIT });
    // `viewerId` is in the deps so the feed refetches when the viewer's auth
    // session resolves on cold boot — visibility of follower/owner-gated
    // media depends on who is asking, and the request would otherwise run
    // once while anonymous and never refresh.
  }, [userId, viewerId, fetchUserFeed, filter, isPrivate, isOwnProfile]);

  // Fallback: if the primary feed finished and is empty, load the posts feed so
  // media can still be extracted from regular posts. Deliberately UNFILTERED —
  // it is the shared escape hatch for a profile whose media never made it into
  // a filtered feed, so narrowing it to `videos` would defeat its purpose.
  useEffect(() => {
    if (!userId || (isPrivate && !isOwnProfile)) return;

    const isLoaded = !!primaryFeed && !primaryFeed.isLoading;
    // Empty AND at its end: an empty page that continues is read past first.
    const isEmpty =
      (primaryFeed?.items?.length || 0) === 0 && !(primaryFeed?.hasMore && primaryFeed.nextCursor);
    const postsLoaded = !!postsFeed;

    if (isLoaded && isEmpty && !postsLoaded) {
      fetchUserFeed(userId, { type: 'posts', limit: PROFILE_POSTS_FEED_LIMIT });
    }
  }, [
    userId,
    viewerId,
    primaryFeed,
    primaryFeed?.isLoading,
    primaryFeed?.items?.length,
    primaryFeed?.hasMore,
    primaryFeed?.nextCursor,
    postsFeed,
    fetchUserFeed,
    isPrivate,
    isOwnProfile,
  ]);

  const items: FeedItem[] = primaryFeed?.items?.length
    ? primaryFeed.items
    : (postsFeed?.items ?? NO_ITEMS);

  // The feed the next page comes from: the filtered one while it holds rows or
  // continues, the fallback once it has ended empty.
  const usingPrimaryFeed =
    (primaryFeed?.items?.length ?? 0) > 0 ||
    Boolean(primaryFeed?.hasMore && primaryFeed.nextCursor) ||
    !postsFeed;
  const activeFeed = usingPrimaryFeed ? primaryFeed : postsFeed;

  const loadMore = useCallback(() => {
    if (!userId || (isPrivate && !isOwnProfile)) return;

    const type = usingPrimaryFeed ? filter : 'posts';
    if (!activeFeed || activeFeed.isLoading || !activeFeed.hasMore || !activeFeed.nextCursor)
      return;

    return fetchUserFeed(userId, {
      type,
      cursor: activeFeed.nextCursor,
      limit: type === 'posts' ? PROFILE_POSTS_FEED_LIMIT : PROFILE_MEDIA_FEED_LIMIT,
    });
  }, [fetchUserFeed, filter, isOwnProfile, isPrivate, activeFeed, usingPrimaryFeed, userId]);

  const restorationKey = JSON.stringify(viewerQueryKeys.feed(viewerId, filter, userId));
  useAdvancePastEmptyPages({
    feedKey: restorationKey,
    empty: items.length === 0,
    hasMore: Boolean(activeFeed?.hasMore && activeFeed.nextCursor),
    isLoading: Boolean(primaryFeed?.isLoading || postsFeed?.isLoading),
    failed: Boolean(activeFeed?.error),
    loadMore,
  });

  return {
    primaryFeed,
    postsFeed,
    items,
    loadMore,
    restorationKey,
  };
}
