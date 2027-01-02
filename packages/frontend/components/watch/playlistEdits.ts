import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import {
  MAX_PLAYLIST_TITLE_LENGTH,
  PLAYLIST_VISIBILITIES,
  WATCH_LATER_PLAYLIST_ID,
  type Playlist,
  type PlaylistDetailResponse,
  type PlaylistListResponse,
  type PlaylistResponse,
  type PlaylistVisibility,
  type ReorderPlaylistItemsRequest,
  type UpdatePlaylistRequest,
} from '@mention/shared-types/watch';
import { viewerQueryKeys as keys } from '@/lib/viewerQueryKeys';
import { authenticatedClient } from '@/utils/api';
import { watchSaveSession } from './playlists';
import { validPlaylistId } from './watchRoutes';

export type PlaylistEdit =
  | { type: 'edit'; title: string; visibility: PlaylistVisibility }
  | { type: 'delete' }
  | { type: 'remove'; postId: string }
  | { type: 'move'; postId: string; neighbor: string; by: -1 | 1 };

type Detail = InfiniteData<PlaylistDetailResponse>;

export function ownsPlaylist(viewer: string | undefined, id: string, playlist: Playlist) {
  return (
    !!viewer &&
    viewer === playlist.ownerId &&
    validPlaylistId(playlist.id) &&
    playlist.id !== WATCH_LATER_PLAYLIST_ID &&
    (playlist.kind === 'playlist' || playlist.kind === 'watch_later') &&
    (id === WATCH_LATER_PLAYLIST_ID ? playlist.kind === 'watch_later' : id === playlist.id)
  );
}

function movePosition(data: Detail, action: Extract<PlaylistEdit, { type: 'move' }>) {
  // The service compacts holes before moving. Unreadable items still occupy
  // a slot, so use the neighbour's index in the full, unfiltered pages.
  const items = data.pages.flatMap((page) => page.items);
  const index = (id: string) =>
    items.findIndex((item) => item.postId === id && item.post?.id === id);
  const from = index(action.postId);
  const to = index(action.neighbor);
  if (from < 0 || to < 0 || Math.sign(to - from) !== action.by) return;
  return to;
}

async function write(data: Detail, action: PlaylistEdit, signal: AbortSignal) {
  const playlist = data.pages[0].playlist;
  // The private alias can create a list. Only write to the concrete id we read.
  const path = `/playlists/${encodeURIComponent(playlist.id)}`;
  const options = { signal, retry: false };
  if (action.type === 'edit' || action.type === 'delete') {
    if (playlist.kind !== 'playlist') return;
    if (action.type === 'delete') {
      await authenticatedClient.delete(path, options);
      return { playlist: null };
    }
    const title = action.title.trim();
    if (
      !title ||
      title.length > MAX_PLAYLIST_TITLE_LENGTH ||
      !PLAYLIST_VISIBILITIES.includes(action.visibility)
    )
      return;
    const body: UpdatePlaylistRequest = { title, visibility: action.visibility };
    return (await authenticatedClient.put<PlaylistResponse>(path, body, options)).data;
  }
  const { postId } = action;
  if (action.type === 'remove') {
    if (
      !postId ||
      !data.pages.some((page) =>
        page.items.some((item) => item.postId === postId && item.post?.id === postId),
      )
    )
      return;
    return (
      await authenticatedClient.delete<PlaylistResponse>(
        `${path}/items/${encodeURIComponent(postId)}`,
        options,
      )
    ).data;
  }
  const position = movePosition(data, action);
  if (position === undefined) return;
  const body: ReorderPlaylistItemsRequest = { postId, position };
  return (await authenticatedClient.patch<PlaylistResponse>(`${path}/items`, body, options)).data;
}

/** Operate on a still-owned detail and never replay writes under a new account. */
export async function editPlaylist(
  client: QueryClient,
  viewer: string,
  id: string,
  action: PlaylistEdit,
) {
  const data = client.getQueryData<Detail>(keys.playlist(viewer, id));
  const playlist = data?.pages[0]?.playlist;
  if (!data || !playlist || !ownsPlaylist(viewer, id, playlist)) return;
  const session = watchSaveSession(viewer);
  if (!session) return;
  const { signal } = session;
  try {
    const result = await write(data, action, signal);
    if (signal.aborted) return;
    const updated = result?.playlist;
    if (
      !result ||
      (action.type !== 'delete' &&
        (!updated ||
          updated.ownerId !== viewer ||
          updated.id !== playlist.id ||
          updated.kind !== playlist.kind))
    )
      return 'failed';

    const own = keys.profilePlaylists(viewer, viewer, true);
    const listed = keys.profilePlaylists(viewer, viewer, false);
    const lists =
      playlist.visibility === 'public' || updated?.visibility === 'public' ? [own, listed] : [own];
    const membership =
      action.type === 'delete'
        ? keys.playlistMemberships(viewer)
        : action.type === 'remove'
          ? keys.playlistsContaining(viewer, action.postId)
          : undefined;
    const ids =
      playlist.kind === 'watch_later' ? [playlist.id, WATCH_LATER_PLAYLIST_ID] : [playlist.id];
    const details = ids.map((item) => keys.playlist(viewer, item));
    // Do not let older reads put back a deleted entry or its saved tick.
    await Promise.all(
      [...lists, ...details, ...(membership ? [membership] : [])].map((queryKey) =>
        client.cancelQueries({ queryKey }),
      ),
    );
    if (signal.aborted) return;
    for (const queryKey of lists) {
      const replacement =
        updated && (queryKey === own || updated.visibility === 'public') ? [updated] : [];
      client.setQueryData<InfiniteData<PlaylistListResponse>>(
        queryKey,
        (old) =>
          old && {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              playlists: page.playlists.flatMap((item) =>
                item.id === playlist.id ? replacement : [item],
              ),
            })),
          },
      );
      void client.invalidateQueries({ queryKey });
    }
    if (membership) {
      client.setQueriesData<string[]>({ queryKey: membership }, (old) =>
        old?.filter((item) => item !== playlist.id),
      );
      void client.invalidateQueries({ queryKey: membership });
    }
    for (const item of ids) {
      const queryKey = keys.playlistOrder(viewer, item);
      if (!updated) client.removeQueries({ queryKey });
      else if (action.type === 'remove')
        client.setQueryData<string[]>(queryKey, (old) =>
          old?.filter((postId) => postId !== action.postId),
        );
    }
    for (const queryKey of details) {
      client.setQueryData<Detail>(
        queryKey,
        (old) =>
          old &&
          (updated
            ? { ...old, pages: old.pages.map((page) => ({ ...page, playlist: updated })) }
            : { pages: [], pageParams: [] }),
      );
    }
    if (action.type === 'move' || action.type === 'remove') {
      // Re-read from the start so every next cursor follows the new positions.
      await Promise.all(details.map((queryKey) => client.invalidateQueries({ queryKey })));
    }
    if (!signal.aborted) return 'saved' as const;
  } catch {
    if (!signal.aborted) return 'failed' as const;
  } finally {
    session.onClosed();
  }
}
