import { useEffect, type ReactElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HydratedPost } from '@mention/shared-types/post';
import type { Playlist, PlaylistDetailResponse } from '@mention/shared-types/watch';
import { useWatchQueue, usePublishWatchQueue } from '@/components/videos/watchQueue';
import { videoConsentKey } from '@/components/videos/videoWarning';
import ProfilePlaylists from '@/components/Profile/ProfilePlaylists';
import PlaylistQueue from '../PlaylistQueue';
import {
  nextPlaylistPage,
  playlistTarget,
  playlistVideos,
  shuffledPlaylist,
  usePlaylist,
  useProfilePlaylists,
} from '../playlists';
import { validPlaylistId } from '../watchRoutes';

const mockPublic = jest.fn();
const mockPrivate = jest.fn();
const mockPush = jest.fn();
const mockCovers = jest.fn();
let mockReader: string | undefined;
let mockReady = true;
jest.mock('@/utils/api', () => ({
  publicClient: { get: (...args: unknown[]) => mockPublic(...args) },
  authenticatedClient: { get: (...args: unknown[]) => mockPrivate(...args) },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    isAuthResolved: true,
    isAuthenticated: !!mockReader,
    canUsePrivateApi: !!mockReader && mockReady,
    user: mockReader ? { id: mockReader } : undefined,
  }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockTranslate, i18n: { language: 'en' } }),
}));
const mockTranslate = (key: string) => key;
jest.mock('@/lib/navigation/router', () => ({
  Link: 'Link',
  useRouter: () => ({ push: mockPush }),
}));
jest.mock('@/services/feedService', () => ({
  feedService: { getPostsByIds: (...args: unknown[]) => mockCovers(...args) },
}));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: 'Empty' }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ MediaGridSkeleton: 'Loading' }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('expo-image', () => ({ Image: 'Poster' }));
jest.mock('@/components/videos/videoMetadata', () => ({
  videoTitleText: (value: string) => value,
}));

const playlist = {
  id: 'mix',
  ownerId: 'me',
  kind: 'playlist',
  title: 'Music',
  visibility: 'public',
  itemCount: 3,
} as Playlist;
const later = {
  ...playlist,
  id: 'private-id',
  kind: 'watch_later',
  title: '',
  visibility: 'private',
} as Playlist;
const historyKey = 'my-queue';
const movie = {
  type: 'video',
  id: 'movie',
  orientation: 'landscape',
  url: 'https://cdn.example/video',
  posterUrl: 'cover.jpg',
};
const clip = { ...movie, id: 'clip', width: 360, height: 640 };
function row(id: string, media: object[], sensitive = false) {
  return {
    postId: id,
    position: 0,
    addedAt: '2026-03-21',
    post: {
      id,
      content: { title: id, media },
      metadata: { visibility: 'public', isSensitive: sensitive },
      viewerState: { resumeMediaIndex: 1, resumePosition: 33 },
    } as HydratedPost,
  };
}
const first = row('first', [movie]);
const second = row('second', [clip, movie]);
const page: PlaylistDetailResponse = {
  playlist,
  items: [first, second, row('third', [clip])],
  hasMore: false,
};
let renderer: TestRenderer.ReactTestRenderer | undefined;
let client: QueryClient;
const all = (name: string) => renderer?.root.findAll(({ type }) => String(type) === name) ?? [];
beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockReader = undefined;
  mockReady = true;
  mockPublic.mockResolvedValue({ data: page });
  mockPrivate.mockResolvedValue({ data: page });
  mockCovers.mockResolvedValue([]);
  client = new QueryClient();
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  client.clear();
  jest.useRealTimers();
});
async function render(element: ReactElement) {
  const wrapped = <QueryClientProvider client={client}>{element}</QueryClientProvider>;
  await act(async () => {
    if (renderer) renderer.update(wrapped);
    else renderer = TestRenderer.create(wrapped);
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(15);
  });
}
function Detail({ id }: { id: string }) {
  usePlaylist(id);
  return null;
}
function Profile({ own }: { own: boolean }) {
  useProfilePlaylists('me', own);
  return null;
}

it('never queries private lists while anonymous or restoring the session, even when explicitly linked', async () => {
  await render(<Detail id="watch-later" />);
  await render(<Profile own />);
  await render(<Detail id="../containing" />);
  mockReader = 'me';
  mockReady = false;
  await render(<Profile own />);
  await render(<Detail id="watch-later" />);
  expect(mockPublic).not.toHaveBeenCalled();
  expect(mockPrivate).not.toHaveBeenCalled();
  mockReady = true;
  await render(<Detail id="watch-later" />);
  expect(mockPrivate).toHaveBeenCalledWith(
    '/playlists/watch-later',
    expect.objectContaining({ retry: false }),
  );
  expect(validPlaylistId('..')).toBe(false);
});

it('uses public links for guests and never retries a refused member read as a guest', async () => {
  mockPublic.mockResolvedValueOnce({ data: { playlists: [playlist], hasMore: false } });
  await render(<Profile own={false} />);
  await render(<Detail id="mix" />);
  expect(mockPublic.mock.calls.map(([path]) => path)).toEqual([
    '/playlists/users/me',
    '/playlists/mix',
  ]);
  mockReader = 'me';
  mockPrivate.mockRejectedValueOnce({ status: 403 });
  await render(<Detail id="mix" />);
  expect(mockPrivate).toHaveBeenCalledTimes(1);
  expect(mockPublic).toHaveBeenCalledTimes(2);
});

it('places Watch later first only on the owner’s profile and batches readable covers once', async () => {
  mockReader = 'me';
  mockPrivate.mockResolvedValueOnce({
    data: {
      playlists: [
        { ...playlist, coverPostId: 'first' },
        { ...later, coverPostId: 'sensitive' },
        playlist,
      ],
      hasMore: false,
    },
  });
  mockCovers.mockResolvedValue([first.post, row('sensitive', [movie], true).post]);
  await render(<ProfilePlaylists own owner="me" />);
  expect(mockPrivate).toHaveBeenCalledWith(
    '/playlists',
    expect.objectContaining({ params: { limit: 20 } }),
  );
  expect(mockCovers).toHaveBeenCalledWith(['sensitive', 'first'], expect.anything());
  expect(all('Link').map(({ props }) => props.href.params.id)).toEqual(['watch-later', 'mix']);
  expect(all('Poster')).toHaveLength(1);
});

it('picks the first wide attachment, falls back to a clip and excludes unreadable, duplicate or GIF posts', () => {
  const videos = playlistVideos(
    [
      page,
      {
        ...page,
        items: [
          first,
          { postId: 'missing', position: 3, addedAt: '' },
          row('gif', [{ ...movie, gifLike: true }]),
        ],
      },
    ],
    null,
  );
  expect(videos.map((v) => [v.post.id, v.mediaIndex, v.resume])).toEqual([
    ['first', 0, undefined],
    ['second', 1, 33],
    ['third', 0, undefined],
  ]);
  expect(playlistTarget(videos[1], playlist.id, true)).toEqual({
    pathname: '/watch/[id]/[mediaIndex]',
    params: { id: 'second', mediaIndex: '1', list: 'mix', shuffle: '1' },
  });
  expect(playlistTarget(videos[2], playlist.id)).toEqual({
    pathname: '/watch/[id]/[mediaIndex]',
    params: { id: 'third', mediaIndex: '0', list: 'mix' },
  });
  expect(nextPlaylistPage({ ...page, hasMore: true, nextCursor: 'a' }, [undefined])).toBe('a');
  expect(
    nextPlaylistPage({ ...page, hasMore: true, nextCursor: 'a' }, [undefined, 'a']),
  ).toBeUndefined();
  const ids = ['1', '2', '3', '4'];
  expect(shuffledPlaylist(ids, '3', () => 0)).toEqual(['3', '2', '4', '1']);
  expect(ids).toEqual(['1', '2', '3', '4']);
});

let suggestions: ReturnType<typeof useWatchQueue>;
const rail = [{ id: 'unrelated', mediaIndex: 0, title: 'Outside' }];
function Watch({ id, shuffle = false }: { id: string; shuffle?: boolean }) {
  usePublishWatchQueue(id, mockReader, rail);
  const current = useWatchQueue(videoConsentKey(historyKey, mockReader));
  useEffect(() => {
    suggestions = current;
  }, [current]);
  return <PlaylistQueue id={id} list="mix" queueKey={historyKey} shuffle={shuffle} />;
}

it('keeps the playlist ahead of the recommendations, opens indexed videos, and stops on the last one', async () => {
  await render(<Watch id="first" />);
  expect(suggestions?.map(({ id }) => id)).toEqual(['second', 'third']);
  const destination = {
    pathname: '/watch/[id]/[mediaIndex]',
    params: { id: 'second', mediaIndex: '1', list: 'mix' },
  };
  expect(suggestions?.[0].destination).toEqual(destination);
  act(() => all('Button')[0].props.onPress());
  expect(mockPush).toHaveBeenCalledWith(destination);
  await render(<Watch id="third" />);
  expect(suggestions).toEqual([]);
  expect(mockPublic).toHaveBeenCalledTimes(1);
});

it('keeps shuffled order across selections and blocks autoplay over a content warning', async () => {
  await render(<Watch id="first" shuffle />);
  const next = suggestions?.map(({ id }) => id);
  expect(next).toHaveLength(2);
  await render(<Watch id={next?.[0] ?? ''} shuffle />);
  expect(suggestions?.map(({ id }) => id)).toEqual(next?.slice(1));
  mockReader = 'me';
  mockPrivate.mockResolvedValueOnce({
    data: { ...page, items: [first, row('warning', [movie], true), second] },
  });
  await render(<Watch id="first" />);
  expect(suggestions).toEqual([]);
});
