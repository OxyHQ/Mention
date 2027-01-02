import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import {
  MAX_PLAYLIST_TITLE_LENGTH,
  WATCH_LATER_PLAYLIST_ID,
  type AddPlaylistItemRequest,
  type CreatePlaylistRequest,
  type Playlist,
  type PlaylistListResponse,
  type PlaylistResponse,
  type PlaylistVisibility,
} from '@mention/shared-types/watch';
import { watchSaveSession } from './playlists';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { authenticatedClient } from '@/utils/api';
import { validPlaylistId } from './watchRoutes';

export type PlaylistChange =
  { id: string; checked: boolean } | { title: string; visibility: PlaylistVisibility };

function refreshPlaylist(client: QueryClient, viewer: string, id: string) {
  void client.invalidateQueries({ queryKey: viewerQueryKeys.playlist(viewer, id) });
  void client.invalidateQueries({ queryKey: viewerQueryKeys.playlistOrder(viewer, id) });
}

function updateOwnList(data: InfiniteData<PlaylistListResponse> | undefined, playlist: Playlist) {
  if (!data) return;
  const exists = data.pages.some((page) => page.playlists.some((p) => p.id === playlist.id));
  const pages = data.pages.map((page, index) => ({
    ...page,
    playlists:
      !exists && !index
        ? [playlist, ...page.playlists]
        : page.playlists.map((p) => (p.id === playlist.id ? playlist : p)),
  }));
  return { ...data, pages };
}

/** Creating and adding are separate writes. Keep an accepted playlist on a failed add. */
export async function changePlaylist(
  client: QueryClient,
  viewer: string,
  postId: string,
  change: PlaylistChange,
) {
  const session = watchSaveSession(viewer);
  if (!session) return;
  const { signal } = session;
  const options = { signal, retry: false };
  const membership = viewerQueryKeys.playlistsContaining(viewer, postId);
  const lists = viewerQueryKeys.profilePlaylists(viewer, viewer, true);
  const adding = !('id' in change) || change.checked;
  let created: Playlist | undefined;
  let id = 'id' in change ? change.id : undefined;
  try {
    if ('title' in change) {
      const title = change.title.trim();
      if (!title || title.length > MAX_PLAYLIST_TITLE_LENGTH) return;
      const body: CreatePlaylistRequest = { title, visibility: change.visibility };
      const { data } = await authenticatedClient.post<PlaylistResponse>(
        '/playlists',
        body,
        options,
      );
      if (signal.aborted) return;
      if (
        data.playlist.ownerId !== viewer ||
        data.playlist.kind !== 'playlist' ||
        !validPlaylistId(data.playlist.id)
      )
        throw new Error('Invalid playlist');
      created = data.playlist;
      id = created.id;
    }
    if (!validPlaylistId(id)) return;
    const path = `/playlists/${encodeURIComponent(id)}/items`;
    const body: AddPlaylistItemRequest = { postId };
    const {
      data: { playlist },
    } = adding
      ? await authenticatedClient.post<PlaylistResponse>(path, body, options)
      : await authenticatedClient.delete<PlaylistResponse>(
          `${path}/${encodeURIComponent(postId)}`,
          options,
        );
    if (signal.aborted) return;
    const later = id === WATCH_LATER_PLAYLIST_ID;
    if (
      playlist.ownerId !== viewer ||
      !validPlaylistId(playlist.id) ||
      (later ? playlist.kind !== 'watch_later' : playlist.id !== id)
    )
      throw new Error('Incorrect playlist');

    // A read that began before the write must not put the old ticks or counts back.
    await Promise.all([membership, lists].map((queryKey) => client.cancelQueries({ queryKey })));
    if (signal.aborted) return;
    client.setQueryData<string[]>(membership, (old) => {
      if (!old) return;
      const other = old.filter((value) => value !== playlist.id);
      return adding ? [...other, playlist.id] : other;
    });
    client.setQueryData<InfiniteData<PlaylistListResponse>>(lists, (data) =>
      updateOwnList(data, playlist),
    );
    refreshPlaylist(client, viewer, playlist.id);
    if (later) refreshPlaylist(client, viewer, WATCH_LATER_PLAYLIST_ID);
    if (playlist.visibility === 'public') {
      void client.invalidateQueries({
        queryKey: viewerQueryKeys.profilePlaylists(viewer, viewer, false),
      });
    }
    return { status: adding ? 'added' : 'removed', playlist } as const;
  } catch {
    if (signal.aborted) return;
    if (created) {
      const empty = created;
      client.setQueryData<InfiniteData<PlaylistListResponse>>(lists, (data) =>
        updateOwnList(data, empty),
      );
    }
    void client.invalidateQueries({ queryKey: lists });
    if (!id) return { status: 'createFailed' } as const;
    void client.invalidateQueries({ queryKey: membership });
    refreshPlaylist(client, viewer, id);
    if (created) return { status: 'createdNotSaved', playlist: created } as const;
    return { status: 'failed' } as const;
  } finally {
    session.onClosed();
  }
}
