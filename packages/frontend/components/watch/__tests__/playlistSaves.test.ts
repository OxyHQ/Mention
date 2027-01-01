import { QueryClient } from '@tanstack/react-query';
import { MAX_PLAYLIST_TITLE_LENGTH, type Playlist } from '@mention/shared-types/watch';
import { viewerQueryKeys as keys } from '@/lib/viewerQueryKeys';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { changePlaylist } from '../playlistSaves';

jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: jest.fn() }));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { post: jest.fn(), delete: jest.fn() },
}));
const api = jest.mocked(authenticatedClient);
const owner = 'watch-reader';
const post = 'a/b?c';
const saved = keys.playlistsContaining(owner, post);
const own = keys.profilePlaylists(owner, owner, true);
const mix = {
  id: 'mix',
  ownerId: owner,
  title: 'Music',
  kind: 'playlist',
  visibility: 'public',
  itemCount: 3,
} as Playlist;
const later = {
  ...mix,
  id: 'private-id',
  kind: 'watch_later',
  title: '',
  visibility: 'private',
} as Playlist;
let client: QueryClient;

beforeEach(() => {
  jest.resetAllMocks();
  signInAs(owner);
  client = new QueryClient();
  client.setQueryData(saved, ['mix']);
  client.setQueryData(own, {
    pages: [{ playlists: [mix], hasMore: false }],
    pageParams: [undefined],
  });
});
afterEach(() => {
  client.clear();
  signOutForTests();
});

it('writes the private alias, tracks the real id and refreshes only that viewer’s lists and queues', async () => {
  const affected = ['watch-later', later.id].flatMap((id) => [
    keys.playlist(owner, id),
    keys.playlistOrder(owner, id),
  ]);
  const unchanged = [
    keys.playlist('another', 'watch-later'),
    keys.playlist(owner, 'mix'),
    keys.playlistsContaining('another', post),
  ];
  for (const key of [...affected, ...unchanged]) client.setQueryData(key, []);
  api.post.mockResolvedValueOnce({ data: { playlist: later, added: false } });
  const added = await changePlaylist(client, owner, post, { id: 'watch-later', checked: true });
  expect(added?.status).toBe('added');
  expect(api.post).toHaveBeenCalledWith(
    '/playlists/watch-later/items',
    { postId: post },
    expect.objectContaining({ retry: false }),
  );
  expect(client.getQueryData(saved)).toEqual(['mix', later.id]);
  expect(client.getQueryData(own)).toMatchObject({ pages: [{ playlists: [later, mix] }] });
  for (const key of affected) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  for (const key of unchanged) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  api.delete.mockResolvedValueOnce({
    data: { playlist: { ...later, itemCount: 0 }, removed: false },
  });
  const removed = await changePlaylist(client, owner, post, { id: 'watch-later', checked: false });
  expect(removed?.status).toBe('removed');
  expect(api.delete).toHaveBeenCalledWith(
    '/playlists/watch-later/items/a%2Fb%3Fc',
    expect.objectContaining({ retry: false }),
  );
  expect(client.getQueryData(saved)).toEqual(['mix']);
  expect(client.getQueryData(own)).toMatchObject({
    pages: [{ playlists: [{ ...later, itemCount: 0 }, mix] }],
  });
});

it('changes the correct page and refreshes the public listing without clearing another playlist', async () => {
  const key = keys.profilePlaylists(owner, owner, false);
  client.setQueryData(key, []);
  client.setQueryData(own, {
    pages: [
      { playlists: [later], hasMore: true, nextCursor: 'two' },
      { playlists: [mix], hasMore: false },
    ],
    pageParams: [undefined, 'two'],
  });
  client.setQueryData(saved, ['mix', later.id]);
  api.delete.mockResolvedValueOnce({ data: { playlist: { ...mix, itemCount: 2 } } });
  await changePlaylist(client, owner, post, { id: mix.id, checked: false });
  expect(client.getQueryData(saved)).toEqual([later.id]);
  expect(client.getQueryData(own)).toMatchObject({
    pages: [{ playlists: [later], nextCursor: 'two' }, { playlists: [{ ...mix, itemCount: 2 }] }],
    pageParams: [undefined, 'two'],
  });
  expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});

it('retains a new unchecked playlist after a rejected add without claiming it was saved', async () => {
  const playlist = { ...mix, id: 'train', title: 'Train', visibility: 'private', itemCount: 0 };
  api.post
    .mockResolvedValueOnce({ data: { playlist } })
    .mockRejectedValueOnce(new Error('unreadable'));
  const result = await changePlaylist(client, owner, post, {
    title: ' Train ',
    visibility: 'private',
  });
  expect(result).toEqual({ status: 'createdNotSaved', playlist });
  expect(api.post).toHaveBeenNthCalledWith(
    1,
    '/playlists',
    { title: 'Train', visibility: 'private' },
    expect.objectContaining({ retry: false }),
  );
  expect(api.post).toHaveBeenNthCalledWith(
    2,
    '/playlists/train/items',
    { postId: post },
    expect.objectContaining({ retry: false }),
  );
  expect(client.getQueryData(saved)).toEqual(['mix']);
  expect(client.getQueryData(own)).toMatchObject({ pages: [{ playlists: [playlist, mix] }] });
  expect(client.getQueryState(saved)?.isInvalidated).toBe(true);
});

it('cannot continue a two-step save across a switch away and back to the same account', async () => {
  api.post.mockImplementationOnce(async () => {
    signInAs('another');
    signInAs(owner);
    return { data: { playlist: mix } };
  });
  const result = await changePlaylist(client, owner, post, {
    title: 'Mix',
    visibility: 'unlisted',
  });
  expect(result).toBeUndefined();
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post.mock.calls[0][2]?.signal?.aborted).toBe(true);
  expect(client.getQueryData(saved)).toEqual(['mix']);
  expect(client.getQueryState(saved)?.isInvalidated).toBe(false);
});

it('rejects stale, invalid and mismatched responses before exposing a list or adding the video', async () => {
  for (const title of ['  ', 'x'.repeat(MAX_PLAYLIST_TITLE_LENGTH + 1)]) {
    await changePlaylist(client, owner, post, { title, visibility: 'public' });
  }
  await changePlaylist(client, 'someone', post, { id: 'mix', checked: true });
  await changePlaylist(client, owner, post, { id: '../wrong', checked: true });
  expect(api.post).not.toHaveBeenCalled();
  api.post.mockResolvedValueOnce({ data: { playlist: { ...mix, ownerId: 'someone' } } });
  expect(
    await changePlaylist(client, owner, post, { title: 'Mine', visibility: 'private' }),
  ).toEqual({ status: 'createFailed' });
  expect(api.post).toHaveBeenCalledTimes(1);
  api.post.mockResolvedValueOnce({ data: { playlist: mix } });
  expect(await changePlaylist(client, owner, post, { id: 'watch-later', checked: true })).toEqual({
    status: 'failed',
  });
  expect(client.getQueryData(saved)).toEqual(['mix']);
  expect(client.getQueryData(own)).toMatchObject({ pages: [{ playlists: [mix] }] });
});
