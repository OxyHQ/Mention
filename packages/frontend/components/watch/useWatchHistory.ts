import type { WatchHistoryPage, WatchHistorySettings } from '@mention/shared-types/watch';
import { nextUnvisitedCursor } from '@oxy.so/utils/paging';
import { type InfiniteData, type QueryClient, useInfiniteQuery } from '@tanstack/react-query';
import { type FeedItem, withoutWatchPosition } from '@/db';
import { forgetWatchPositions } from '@/stores/postsStore';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { authenticatedClient } from '@/utils/api';
import { type WatchSpot, withWatchAccount } from '@/components/videos/watchHistory';
import { readHistory } from './watchData';

/** Settings paginates the same localized history whose first page fills Continue watching. */
export function useWatchHistory(viewerId: string | undefined, language: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: viewerQueryKeys.watchHistory(viewerId, language),
    queryFn: ({ pageParam, signal }) => readHistory(signal, language, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page, _pages, _cursor, seen) =>
      page.hasMore ? nextUnvisitedCursor(page.nextCursor, seen) : undefined,
    enabled: enabled && !!viewerId,
    staleTime: 0,
    retry: false,
  });
}

export type HistoryEdit =
  { type: 'pause'; paused: boolean } | { type: 'remove'; postId: string } | { type: 'clear' };

type Pages = InfiniteData<WatchHistoryPage>;

function withoutPost(previous: Pages, postId?: string): Pages {
  if (postId === undefined)
    return { pages: [{ items: [], hasMore: false }], pageParams: [undefined] };
  return {
    ...previous,
    pages: previous.pages.map((page) => ({
      ...page,
      items: page.items.filter((item) => item.postId !== postId),
    })),
  };
}

/** Keep every language and the player's private cache in sync. The deletion
 * only discards local resume points once the server has accepted it. */
export function editWatchHistory(
  client: QueryClient,
  viewerId: string,
  edit: HistoryEdit,
  confirm: (signal: AbortSignal) => Promise<boolean>,
) {
  return withWatchAccount(viewerId, async (signal) => {
    if (!(await confirm(signal)) || signal.aborted) return;
    const options = { signal, retry: false };
    if (edit.type === 'pause') {
      const queryKey = viewerQueryKeys.watchHistorySettings(viewerId);
      await client.cancelQueries({ queryKey });
      if (signal.aborted) return;
      const before = client.getQueryData<WatchHistorySettings>(queryKey);
      // Pause immediately. Wait for the server before resuming any recording.
      if (edit.paused) client.setQueryData(queryKey, { paused: true });
      try {
        const { data } = await authenticatedClient.put<WatchHistorySettings>(
          '/watch/history/settings',
          { paused: edit.paused },
          options,
        );
        if (!signal.aborted) client.setQueryData(queryKey, data);
      } catch (error) {
        if (!signal.aborted && before) client.setQueryData(queryKey, before);
        throw error;
      }
      return;
    }

    const postId = edit.type === 'remove' ? edit.postId : undefined;
    const histories = { queryKey: viewerQueryKeys.watchHistories(viewerId) };
    await client.cancelQueries(histories);
    if (signal.aborted) return;
    const before = client.getQueriesData<Pages>(histories);
    client.setQueriesData<Pages>(histories, (data) => data && withoutPost(data, postId));
    try {
      await authenticatedClient.delete(
        postId === undefined ? '/watch/history' : `/watch/history/${encodeURIComponent(postId)}`,
        options,
      );
    } catch (error) {
      if (!signal.aborted) {
        for (const [key, value] of before) client.setQueryData(key, value);
      }
      throw error;
    }
    if (signal.aborted) return;
    const positions =
      postId === undefined
        ? viewerQueryKeys.watchPositions(viewerId)
        : viewerQueryKeys.watchPosition(viewerId, postId);
    await Promise.all([
      client.cancelQueries({ queryKey: positions }),
      client.cancelQueries(histories),
    ]);
    if (signal.aborted) return;
    if (postId === undefined) {
      client.setQueryData(viewerQueryKeys.watchHistoryCleared(viewerId), true);
      client.setQueriesData<WatchSpot>({ queryKey: positions }, null);
    } else {
      client.setQueryData<WatchSpot>(positions, null);
    }
    // The position marker expires. A revisit must not recover it from an
    // older localized Watch detail or from a cold read of the post cache.
    forgetWatchPositions(postId);
    const videos = client.getQueriesData<FeedItem | null>({
      queryKey: viewerQueryKeys.all(viewerId),
      predicate: ({ queryKey }) => viewerQueryKeys.isFamily(queryKey, 'watch-video'),
    });
    for (const [key, post] of videos) {
      if (!post?.viewerState) continue;
      const next = withoutWatchPosition(post, postId);
      if (next !== post)
        client.setQueryData(key, next, {
          updatedAt: client.getQueryState(key)?.dataUpdatedAt,
        });
    }
    // Reads started after the optimistic update cannot put a removed item back.
    client.setQueriesData<Pages>(histories, (data) => data && withoutPost(data, postId));
    await client.invalidateQueries({ ...histories, refetchType: 'none' });
  });
}
