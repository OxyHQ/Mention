import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import {
  WATCH_LATER_PLAYLIST_ID,
  type Playlist,
  type PlaylistListResponse,
  type PlaylistsContainingPostResponse,
  type PlaylistDetailResponse,
} from '@mention/shared-types/watch';
import type { TFunction } from 'i18next';
import { authenticatedClient, publicClient } from '@/utils/api';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { watchVideo, type VideoPreview } from '@/components/videos/watchVideo';
import { validPlaylistId, watchTarget } from './watchRoutes';

type Page = PlaylistListResponse | PlaylistDetailResponse;
export const playlistPath = (playlist: Playlist) =>
  playlist.kind === 'watch_later' ? WATCH_LATER_PLAYLIST_ID : playlist.id;

export function playlistTitle(t: TFunction, playlist: Playlist) {
  return playlist.kind === 'watch_later' ? t('watch.watchLater') : playlist.title;
}
export function playlistNote(t: TFunction, playlist: Playlist, owned: boolean) {
  const count = playlist.itemCount
    ? t('watch.playlists.videoCount', { count: playlist.itemCount })
    : t('watch.playlists.noVideos');
  return owned && playlist.kind !== 'watch_later'
    ? `${t(`watch.playlists.${playlist.visibility}`)} · ${count}`
    : count;
}

export function nextPlaylistPage(page: Page, seen: readonly (string | undefined)[]) {
  return page.hasMore && page.nextCursor && !seen.includes(page.nextCursor)
    ? page.nextCursor
    : undefined;
}

export async function readPlaylistPage<T extends Page>(
  path: string,
  reader: string | undefined,
  cursor: string | undefined,
  signal: AbortSignal,
) {
  const params = { limit: 20, ...(cursor && { cursor }) };
  const response = reader
    ? await authenticatedClient.get<T>(path, { params, signal, retry: false })
    : await publicClient.get<T>(path, { params, signal });
  return response.data;
}

/** A switch away and back still ends this sheet or operation. */
export function watchSaveSession(viewer: string) {
  if (currentAccountId() !== viewer) return;
  const controller = new AbortController();
  const onClosed = subscribeAccount(() => {
    if (currentAccountId() !== viewer) {
      controller.abort();
      onClosed();
    }
  });
  return { signal: controller.signal, onClosed };
}

export function usePlaylistsContaining(viewer: string | undefined, postId: string) {
  return useQuery({
    queryKey: viewerQueryKeys.playlistsContaining(viewer, postId),
    queryFn: async ({ signal }) => {
      if (!viewer || viewer !== currentAccountId()) throw new Error('Watch reader changed');
      const { data } = await authenticatedClient.get<PlaylistsContainingPostResponse>(
        `/playlists/containing/${encodeURIComponent(postId)}`,
        { signal, retry: false },
      );
      return data.playlistIds;
    },
    enabled: !!viewer && !!postId,
    retry: false,
    staleTime: 30_000,
  });
}

export function useProfilePlaylists(owner: string, own: boolean) {
  const { user, canUsePrivateApi, isAuthResolved, isAuthenticated } = useAuth();
  const reader = canUsePrivateApi ? user?.id : undefined;
  // The own list includes unlisted and private entries, including Watch later.
  const enabled =
    isAuthResolved && !!owner && (own ? reader === owner : !isAuthenticated || !!reader);
  const path = own ? '/playlists' : `/playlists/users/${encodeURIComponent(owner)}`;
  return useInfiniteQuery({
    queryKey: viewerQueryKeys.profilePlaylists(reader, owner, own),
    queryFn: ({ pageParam, signal }) =>
      readPlaylistPage<PlaylistListResponse>(path, reader, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page, _pages, _cursor, seen) => nextPlaylistPage(page, seen),
    enabled,
    retry: false,
  });
}

export function usePlaylist(id: string) {
  const { user, canUsePrivateApi, isAuthResolved, isAuthenticated } = useAuth();
  const reader = canUsePrivateApi ? user?.id : undefined;
  const enabled =
    isAuthResolved &&
    validPlaylistId(id) &&
    (reader || (!isAuthenticated && id !== WATCH_LATER_PLAYLIST_ID));
  return useInfiniteQuery({
    queryKey: viewerQueryKeys.playlist(reader, id),
    queryFn: ({ pageParam, signal }) =>
      readPlaylistPage<PlaylistDetailResponse>(
        `/playlists/${encodeURIComponent(id)}`,
        reader,
        pageParam,
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page, _pages, _cursor, seen) => nextPlaylistPage(page, seen),
    enabled: Boolean(enabled),
    retry: false,
    staleTime: 30_000,
  });
}

export function playlistVideos(
  pages: readonly PlaylistDetailResponse[],
  assets: Parameters<typeof watchVideo>[1],
) {
  const seen = new Set<string>();
  return pages.flatMap(({ items }) =>
    items.flatMap(({ post }) => {
      if (!post || seen.has(post.id)) return [];
      seen.add(post.id);
      const media = post.content.media ?? post.attachments.media ?? [];
      const index = media.findIndex((item) => item.type === 'video' && !item.gifLike);
      const video =
        watchVideo(post, assets) ?? (index < 0 ? null : watchVideo(post, assets, index));
      if (!video) return [];
      const resume =
        (post.viewerState.resumeMediaIndex ?? 0) === video.mediaIndex
          ? post.viewerState.resumePosition
          : undefined;
      return [{ ...video, resume }];
    }),
  );
}

/** A playlist, including its portrait videos, stays in the Watch queue. */
export function playlistTarget(
  video: Pick<VideoPreview, 'post' | 'mediaIndex'>,
  list: string,
  shuffle = false,
) {
  return watchTarget(video.post.id, video.mediaIndex, undefined, { list, shuffle });
}

/** Choose an order once per play. The first item was picked by the reader. */
export function shuffledPlaylist(ids: string[], first: string, random = Math.random) {
  const rest = ids.filter((id) => id !== first);
  for (let n = rest.length - 1; n > 0; n--) {
    const k = Math.floor(random() * (n + 1));
    [rest[k], rest[n]] = [rest[n], rest[k]];
  }
  return ids.includes(first) ? [first, ...rest] : rest;
}
