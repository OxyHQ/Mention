import { QueryClient } from '@tanstack/react-query';
import type { HydratedPost } from '@mention/shared-types/post';
import {
  MAX_PLAYLIST_TITLE_LENGTH,
  type Playlist,
  type PlaylistItem,
} from '@mention/shared-types/watch';
import { viewerQueryKeys as keys } from '@/lib/viewerQueryKeys';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { editPlaylist } from '../playlistEdits';

jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: jest.fn() }));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { put: jest.fn(), delete: jest.fn(), patch: jest.fn() },
}));
const api = jest.mocked(authenticatedClient);
const viewer = 'reader';
const mix: Playlist = {
  id: 'mix',
  ownerId: viewer,
  title: 'Series',
  description: 'Kept',
  kind: 'playlist',
  visibility: 'public',
  itemCount: 3,
  coverPostId: null,
  createdAt: '2026-11-01',
  updatedAt: '2026-11-02',
};
const later: Playlist = { ...mix, id: 'private-id', kind: 'watch_later', visibility: 'private' };
const alias = 'watch-later';
const listKey = keys.profilePlaylists(viewer, viewer, true);
const publicKey = keys.profilePlaylists(viewer, viewer, false);
const detail = keys.playlist(viewer, mix.id);
const change = { type: 'edit', title: '  New   ', visibility: 'private' } as const;
const up = { type: 'move', postId: 'b/c', neighbor: 'a', by: -1 } as const;
const remove = { type: 'remove', postId: 'b/c' } as const;
const options = expect.objectContaining({ signal: expect.anything(), retry: false });
let client: QueryClient;
function entry(postId: string, position: number, hidden = false): PlaylistItem {
  return {
    postId,
    position,
    addedAt: '2026-11-01',
    post: hidden ? undefined : ({ id: postId } as HydratedPost),
  };
}
function pages(playlist: Playlist) {
  return {
    pages: [
      {
        playlist,
        items: [entry('a', 1), entry('hidden', 4, true)],
        hasMore: true,
        nextCursor: 'two',
      },
      { playlist, items: [entry('b/c', 7)], hasMore: false },
    ],
    pageParams: [undefined, 'two'],
  };
}
beforeEach(() => {
  jest.resetAllMocks();
  signInAs(viewer);
  client = new QueryClient();
  client.setQueryData(detail, pages(mix));
  client.setQueryData(listKey, { pages: [{ playlists: [later] }, { playlists: [mix] }] });
  client.setQueryData(publicKey, { pages: [{ playlists: [mix] }] });
});
afterEach(() => {
  client.clear();
  signOutForTests();
});

it('updates just the trimmed title and visibility, preserving the private entry only on the correct profile page', async () => {
  const updated = { ...mix, title: 'New', visibility: 'private' };
  const other = keys.profilePlaylists('other', viewer, false);
  client.setQueryData(other, { pages: [{ playlists: [mix] }] });
  api.put.mockResolvedValueOnce({ data: { playlist: updated } });
  expect(await editPlaylist(client, viewer, mix.id, change)).toBe('saved');
  expect(api.put).toHaveBeenCalledWith(
    '/playlists/mix',
    { title: 'New', visibility: 'private' },
    options,
  );
  expect(client.getQueryData(detail)).toMatchObject({
    pages: [{ playlist: updated }, { playlist: updated }],
  });
  expect(client.getQueryData(listKey)).toMatchObject({
    pages: [{ playlists: [later] }, { playlists: [updated] }],
  });
  expect(client.getQueryData(publicKey)).toEqual({ pages: [{ playlists: [] }] });
  expect(client.getQueryData(other)).toEqual({ pages: [{ playlists: [mix] }] });
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
});

it('moves across pages and hidden entries using compacted indices and never replaces the whole order', async () => {
  api.patch.mockResolvedValue({ data: { playlist: mix } });
  await editPlaylist(client, viewer, mix.id, up);
  await editPlaylist(client, viewer, mix.id, { type: 'move', postId: 'a', neighbor: 'b/c', by: 1 });
  expect(api.patch).toHaveBeenNthCalledWith(
    1,
    '/playlists/mix/items',
    { postId: 'b/c', position: 0 },
    options,
  );
  expect(api.patch).toHaveBeenNthCalledWith(
    2,
    '/playlists/mix/items',
    { postId: 'a', position: 2 },
    options,
  );
  expect(client.getQueryState(detail)?.isInvalidated).toBe(true);
});

it('writes to the real Watch later id, updates the saved tick and keeps the rest of the shuffled queue in place', async () => {
  for (const id of [alias, later.id]) {
    client.setQueryData(keys.playlist(viewer, id), pages(later));
    client.setQueryData(keys.playlistOrder(viewer, id), ['b/c', 'a']);
  }
  const tick = keys.playlistsContaining(viewer, 'b/c');
  const other = keys.playlistsContaining('other', 'b/c');
  client.setQueryData(tick, [mix.id, later.id]);
  client.setQueryData(other, [later.id]);
  api.patch.mockResolvedValueOnce({ data: { playlist: later } });
  await editPlaylist(client, viewer, alias, up);
  expect(api.patch).toHaveBeenCalledWith(
    '/playlists/private-id/items',
    { postId: 'b/c', position: 0 },
    options,
  );
  api.delete.mockResolvedValueOnce({
    data: { playlist: { ...later, itemCount: 2 }, removed: true },
  });
  expect(await editPlaylist(client, viewer, alias, remove)).toBe('saved');
  expect(api.delete).toHaveBeenCalledWith('/playlists/private-id/items/b%2Fc', options);
  for (const id of [alias, later.id]) {
    expect(client.getQueryState(keys.playlist(viewer, id))?.isInvalidated).toBe(true);
    expect(client.getQueryData(keys.playlistOrder(viewer, id))).toEqual(['a']);
  }
  expect(client.getQueryData(tick)).toEqual([mix.id]);
  expect(client.getQueryData(other)).toEqual([later.id]);
  expect(client.getQueryState(publicKey)?.isInvalidated).toBe(false);
});

it('clears even unloaded memberships on delete without disturbing a different owner or their queue', async () => {
  const own = keys.playlistsContaining(viewer, 'outside-loaded-pages');
  const other = keys.playlistsContaining('other', 'outside-loaded-pages');
  const order = keys.playlistOrder(viewer, mix.id);
  const otherOrder = keys.playlistOrder('other', mix.id);
  for (const key of [own, other]) client.setQueryData(key, [mix.id, later.id]);
  for (const key of [order, otherOrder]) client.setQueryData(key, ['a', 'b/c']);
  api.delete.mockResolvedValueOnce({ data: undefined });
  expect(await editPlaylist(client, viewer, mix.id, { type: 'delete' })).toBe('saved');
  expect(api.delete).toHaveBeenCalledWith('/playlists/mix', options);
  expect(client.getQueryData(own)).toEqual([later.id]);
  expect(client.getQueryData(other)).toEqual([mix.id, later.id]);
  expect(client.getQueryData(order)).toBeUndefined();
  expect(client.getQueryData(otherOrder)).toEqual(['a', 'b/c']);
  expect(client.getQueryData(listKey)).toMatchObject({
    pages: [{ playlists: [later] }, { playlists: [] }],
  });
  expect(client.getQueryData(detail)).toMatchObject({ pages: [] });
});

it('refuses non-owners, invalid routes and titles, fixed metadata, unavailable items and stale neighbours before writing', async () => {
  for (const id of [alias, later.id]) {
    client.setQueryData(keys.playlist(viewer, id), pages(later));
    await editPlaylist(client, viewer, id, change);
    await editPlaylist(client, viewer, id, { type: 'delete' });
  }
  for (const id of [alias, 'absent', '../mix']) {
    client.setQueryData(keys.playlist(viewer, id), pages(mix));
    await editPlaylist(client, viewer, id, { type: 'delete' });
  }
  for (const title of ['  ', 'a'.repeat(MAX_PLAYLIST_TITLE_LENGTH + 1)])
    await editPlaylist(client, viewer, mix.id, { ...change, title });
  await editPlaylist(client, viewer, mix.id, { ...up, neighbor: 'hidden' });
  await editPlaylist(client, viewer, mix.id, { ...up, by: 1 });
  await editPlaylist(client, viewer, mix.id, { ...remove, postId: 'hidden' });
  client.setQueryData(detail, pages({ ...mix, ownerId: 'other' }));
  for (const action of [change, remove, up, { type: 'delete' } as const])
    await editPlaylist(client, viewer, mix.id, action);
  client.setQueryData(detail, pages(mix));
  signInAs(null);
  await editPlaylist(client, viewer, mix.id, change);
  expect(api.put).not.toHaveBeenCalled();
  expect(api.patch).not.toHaveBeenCalled();
  expect(api.delete).not.toHaveBeenCalled();
});

it('rejects responses for the wrong account, id or kind and never retries a write', async () => {
  for (const wrong of [{ ownerId: 'other' }, { id: 'other' }, { kind: 'watch_later' }]) {
    api.put.mockResolvedValueOnce({ data: { playlist: { ...mix, ...wrong } } });
    expect(await editPlaylist(client, viewer, mix.id, change)).toBe('failed');
  }
  api.delete.mockRejectedValueOnce(new Error('Forbidden'));
  expect(await editPlaylist(client, viewer, mix.id, { type: 'delete' })).toBe('failed');
  expect(api.delete).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(detail)).toEqual(pages(mix));
  expect(client.getQueryState(listKey)?.isInvalidated).toBe(false);
});

it('ignores both a delayed success and a rejection after switching away and back', async () => {
  api.delete.mockImplementationOnce(async () => {
    signInAs('other');
    signInAs(viewer);
    return { data: undefined };
  });
  expect(await editPlaylist(client, viewer, mix.id, { type: 'delete' })).toBeUndefined();
  expect(api.delete.mock.calls[0][1]?.signal?.aborted).toBe(true);
  api.patch.mockImplementationOnce(async () => {
    signInAs(null);
    signInAs(viewer);
    throw new Error('Aborted');
  });
  expect(await editPlaylist(client, viewer, mix.id, up)).toBeUndefined();
  expect(client.getQueryData(detail)).toEqual(pages(mix));
  expect(client.getQueryState(listKey)?.isInvalidated).toBe(false);
});
