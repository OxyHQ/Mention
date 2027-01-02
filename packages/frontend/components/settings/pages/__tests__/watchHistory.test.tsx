import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TestRenderer, { act } from 'react-test-renderer';
import { buildFeedKey, type FeedItem, setFeedItems } from '@/db';
import { memClearAll, memUpsertPost } from '@/db/memoryStore';
import { useFeedSelector, usePostSelector, usePostsStore } from '@/stores/postsStore';
import { followSessionRuntime } from '@/lib/accountScope';
import { viewerQueryKeys as keys } from '@/lib/viewerQueryKeys';
import WatchHistorySettings from '../privacy/watch-history';

let mockReader: string | undefined;
let mockPending: boolean;
const mockGet = jest.fn();
const mockDelete = jest.fn();
const mockPut = jest.fn();
const mockConfirm = jest.fn();
const mockPush = jest.fn();
const mockToast = jest.fn();

jest.mock('@/db/database', () => jest.requireActual('@/db/database.web'));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockReader ? { id: mockReader } : undefined,
    isAuthResolved: true,
    canUsePrivateApi: !!mockReader && !mockPending,
    isPrivateApiPending: mockPending,
  }),
  OxyAuthPrompt: 'SignIn',
}));
jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (...args: unknown[]) => mockGet(...args),
    put: (...args: unknown[]) => mockPut(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'es-MX', resolvedLanguage: 'es' },
  }),
}));
jest.mock('@/stores/trendsStore', () => ({ useTrendsStore: jest.fn() }));
jest.mock('@/utils/alerts', () => ({ confirmDialog: (args: unknown) => mockConfirm(args) }));
jest.mock('@/context/MentionSettingsContext', () => ({
  useSettingsRouter: () => ({ push: mockPush }),
}));
jest.mock('@/utils/mediaUrls', () => ({ videoPosterUrl: (id: string) => id }));
jest.mock('@/components/common/VideoPosterCell', () => 'Poster');
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: 'EmptyState' }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ ListSkeleton: 'Skeleton' }));
jest.mock('@oxy.so/bloom/admonition', () => ({ Admonition: 'Notice' }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: {} }) }));
jest.mock('@oxy.so/bloom/settings-modal', () => ({ SettingsSection: 'Section' }));

const settings = '/watch/history/settings';
const history = '/watch/history';
const post = {
  id: 'p1',
  metadata: {},
  user: { username: 'someone', name: { displayName: 'Writer' } },
  content: {
    title: 'A film',
    media: [
      { id: 'image', type: 'image' },
      {
        id: 'video',
        url: 'https://example.invalid/1.mp4',
        type: 'video',
        width: 900,
        height: 600,
        posterUrl: 'poster.jpg',
      },
    ],
  },
};
const cachedVideo = (id: string) =>
  ({
    ...post,
    id,
    viewerState: { isSaved: true, resumePosition: 63, resumeMediaIndex: 1 },
  }) as FeedItem;
const video = { post, postId: 'p1', position: 11, mediaIndex: 1, duration: 60 };
const film = {
  postId: 'movie',
  position: 31,
  mediaIndex: 0,
  duration: null,
  film: {
    id: 'movie',
    title: 'Episode 1',
    series: { title: 'Series' },
    runtimeMinutes: 20,
    cardLandscape: { url: 'movie.jpg' },
  },
};
const first = { items: [video, film], hasMore: false };
const snapshot = { pages: [first], pageParams: [undefined] };
const readDefault = (path: string) =>
  Promise.resolve({ data: path === settings ? { paused: false } : first });

let client: QueryClient;
let renderer: TestRenderer.ReactTestRenderer;
let notify: () => void;
let stop: () => void;
beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers();
  mockPending = false;
  mockReader = 'me';
  client = new QueryClient();
  mockGet.mockImplementation(readDefault);
  mockPut.mockImplementation((_path: string, body: unknown) => Promise.resolve({ data: body }));
  mockDelete.mockResolvedValue({ data: {} });
  mockConfirm.mockResolvedValue(true);
  stop = followSessionRuntime({
    getSnapshot: () => ({ account: mockReader ? { id: mockReader } : null }),
    subscribe: (listener) => {
      notify = listener;
      return () => {};
    },
  });
});
afterEach(() => {
  act(() => renderer?.unmount());
  stop();
  memClearAll();
  client.clear();
  jest.useRealTimers();
});
const find = (type: string) => renderer.root.findAll((node) => String(node.type) === type);
const links = () =>
  renderer.root.findAll(({ props }) => props.accessibilityRole === 'link' && !!props.onPress, {
    deep: false,
  });
const button = (title: string) =>
  find('Button').find(({ props }) => (props.accessibilityLabel ?? props.children) === title);
const settle = async () => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(10);
  });
};
async function mount() {
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>
        <WatchHistorySettings />
      </QueryClientProvider>,
    );
  });
  await settle();
}
async function press(title: string) {
  const target = button(title);
  if (!target || target.props.disabled) throw new Error(`Missing or disabled action: ${title}`);
  await act(async () => {
    target.props.onPress();
  });
  await settle();
}

it.each([true, false])(
  'keeps history private while signed out or awaiting a session (%s)',
  async (pending) => {
    mockPending = pending;
    if (!pending) mockReader = undefined;
    await mount();
    expect(find(pending ? 'Skeleton' : 'SignIn')).toHaveLength(1);
    if (!pending) expect(find('SignIn')[0].props.style).toMatchObject({ paddingHorizontal: 0 });
    expect(mockGet).not.toHaveBeenCalled();
  },
);

it('shows an empty history for removed posts or attachments while keeping the clear action available', async () => {
  mockGet.mockImplementation((path: string) =>
    path === settings
      ? readDefault(path)
      : Promise.resolve({
          data: { items: [{ postId: 'gone' }, { ...video, mediaIndex: 4 }], hasMore: false },
        }),
  );
  await mount();
  expect(links()).toHaveLength(0);
  expect(find('EmptyState')[0].props.title).toBe('watch.library.historyEmptyTitle');
  expect(button('watch.library.clearAll')).toBeDefined();
});

it('paginates past unavailable rows, retries the same cursor and visits a video, episode or clip exactly once', async () => {
  const clip = {
    ...video,
    postId: 'clip',
    post: {
      ...post,
      id: 'clip',
      metadata: { isSensitive: true },
      content: {
        title: 'Hidden caption',
        media: [post.content.media[0], { ...post.content.media[1], height: 1600 }],
      },
    },
  };
  const page = { items: [{ postId: 'gone' }], hasMore: true, nextCursor: 'next' };
  let failed = false;
  mockGet.mockImplementation(async (path: string, { params }: { params?: { cursor?: string } }) => {
    if (path === settings) return { data: { paused: false } };
    if (!params?.cursor) return { data: page };
    if (!failed) {
      failed = true;
      throw Error('offline');
    }
    return { data: { items: [video, film, video, clip], hasMore: true, nextCursor: 'next' } };
  });
  await mount();
  expect(links()).toHaveLength(0);
  expect(find('EmptyState')).toHaveLength(0);
  await press('common.loadMore');
  await press('common.retry');
  expect(mockGet).toHaveBeenLastCalledWith(
    history,
    expect.objectContaining({ params: { lang: 'es', cursor: 'next' }, retry: false }),
  );
  expect(button('common.loadMore')).toBeUndefined();
  expect(links().map(({ props }) => props.accessibilityLabel)).toEqual([
    'A film, Writer',
    'Episode 1, Series',
    'videos.reel, Writer',
  ]);
  expect(find('Poster').map(({ props }) => props.posterUri)).toEqual([
    'poster.jpg',
    'movie.jpg',
    undefined,
  ]);
  act(() => {
    for (const link of links()) link.props.onPress();
  });
  expect(mockPush.mock.calls).toEqual([['/watch/p1/1'], ['/watch/movie'], ['/clips/clip/1']]);
});

it('retries a failed settings read without asking for history again', async () => {
  let fail = true;
  mockGet.mockImplementation((path: string) => {
    if (path === settings && fail) {
      fail = false;
      return Promise.reject(Error('offline'));
    }
    return readDefault(path);
  });
  await mount();
  expect(button('watch.library.pause')).toBeUndefined();
  await act(async () => find('EmptyState')[0].props.error.onRetry());
  await settle();
  expect(button('watch.library.pause')).toBeDefined();
  expect(mockGet.mock.calls.filter(([url]) => url === history)).toHaveLength(1);
});

it('confirms a pause, rolls back a rejection, then resumes only after the server accepts it', async () => {
  await mount();
  mockConfirm.mockResolvedValueOnce(false);
  await press('watch.library.pause');
  expect(mockPut).not.toHaveBeenCalled();
  mockPut.mockRejectedValueOnce(Error('offline'));
  await press('watch.library.pause');
  expect(mockToast).toHaveBeenCalledWith('watch.library.failed', { type: 'error' });
  expect(client.getQueryData(keys.watchHistorySettings('me'))).toEqual({ paused: false });
  await press('watch.library.pause');
  expect(mockConfirm).toHaveBeenLastCalledWith(
    expect.objectContaining({ destructive: false, title: 'watch.library.pauseTitle' }),
  );
  expect(find('Notice')).toHaveLength(1);
  expect(links()).toHaveLength(2);
  await press('watch.library.resume');
  expect(mockConfirm).toHaveBeenCalledTimes(3);
  expect(mockPut.mock.calls.map(([url, body]) => [url, body])).toEqual([
    [settings, { paused: true }],
    [settings, { paused: true }],
    [settings, { paused: false }],
  ]);
  expect(find('Notice')).toHaveLength(0);
});

it('removes a single video and then all history only for the active account in every language', async () => {
  const spanish = keys.watchHistory('me', 'es');
  const english = keys.watchHistory('me', 'en');
  const other = keys.watchHistory('other', 'es');
  for (const key of [english, other]) client.setQueryData(key, snapshot);
  const saved = { position: 55, mediaIndex: 1 };
  for (const id of ['me', 'other']) {
    for (const postId of ['p1', 'movie'])
      client.setQueryData(keys.watchPosition(id, postId), saved);
  }
  await mount();
  const remove = 'watch.library.remove, A film';
  mockConfirm.mockResolvedValueOnce(false);
  await press(remove);
  expect(mockDelete).not.toHaveBeenCalled();
  mockDelete.mockRejectedValueOnce(Error('offline'));
  await press(remove);
  expect(links()).toHaveLength(2);
  expect(client.getQueryData(english)).toEqual(snapshot);
  expect(client.getQueryData(keys.watchPosition('me', 'p1'))).toEqual(saved);
  await press(remove);
  expect(mockDelete).toHaveBeenLastCalledWith(
    '/watch/history/p1',
    expect.objectContaining({ retry: false }),
  );
  expect(mockConfirm).toHaveBeenLastCalledWith(
    expect.objectContaining({ destructive: true, message: 'A film' }),
  );
  for (const key of [spanish, english]) {
    expect(client.getQueryData(key)).toMatchObject({ pages: [{ items: [film] }] });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  }
  expect(client.getQueryData(keys.watchPosition('me', 'p1'))).toBeNull();
  expect(client.getQueryData(keys.watchPosition('me', 'movie'))).toEqual(saved);
  expect(links()).toHaveLength(1);
  await press('watch.library.clearAll');
  expect(mockDelete).toHaveBeenLastCalledWith(history, expect.objectContaining({ retry: false }));
  expect(mockConfirm).toHaveBeenLastCalledWith(
    expect.objectContaining({ destructive: true, title: 'watch.library.clearTitle' }),
  );
  expect(links()).toHaveLength(0);
  expect(find('EmptyState')[0].props.title).toBe('watch.library.historyEmptyTitle');
  expect(client.getQueryData(keys.watchPosition('me', 'movie'))).toBeNull();
  expect(client.getQueryData(keys.watchHistoryCleared('me'))).toBe(true);
  expect(client.getQueryData(other)).toEqual(snapshot);
  expect(client.getQueryData(keys.watchPosition('other', 'movie'))).toEqual(saved);
  expect(client.getQueryData(keys.watchHistoryCleared('other'))).toBeUndefined();
});

it('does not revive deleted progress from warm selectors, localized reads or a cold start', async () => {
  const a = cachedVideo('p1');
  const b = cachedVideo('movie');
  setFeedItems(buildFeedKey('posts'), [a, b], { hasMore: false, totalCount: 2, lastUpdated: 1 });
  for (const lang of ['en', 'es']) {
    for (const item of [a, b])
      client.setQueryData(keys.watchVideo('me', item.id, lang), item, { updatedAt: 123 });
  }
  const other = keys.watchVideo('other', a.id, 'en');
  client.setQueryData(other, a);
  const filmKey = keys.watchFilm('me', b.id, 'en');
  client.setQueryData(filmKey, film);
  const observed = jest.fn();
  function Probe() {
    observed(
      usePostSelector(a.id)?.viewerState,
      useFeedSelector('posts').items.map((item) => item.viewerState),
    );
    return null;
  }
  await mount();
  let probe!: TestRenderer.ReactTestRenderer;
  act(() => {
    probe = TestRenderer.create(<Probe />);
  });
  expect(observed).toHaveBeenLastCalledWith(a.viewerState, [a.viewerState, b.viewerState]);
  const remove = 'watch.library.remove, A film';
  mockDelete.mockRejectedValueOnce(Error('offline'));
  await press(remove);
  expect((await usePostsStore.getState().getPostById(a.id))?.viewerState).toEqual(a.viewerState);
  await press(remove);
  const clean = { isSaved: true };
  expect(observed).toHaveBeenLastCalledWith(clean, [clean, b.viewerState]);
  for (const lang of ['en', 'es']) {
    const key = keys.watchVideo('me', a.id, lang);
    expect(client.getQueryData(key)).toEqual({ ...a, viewerState: clean });
    expect(client.getQueryState(key)?.dataUpdatedAt).toBe(123);
    expect(client.getQueryData(keys.watchVideo('me', b.id, lang))).toEqual(b);
  }
  expect((await usePostsStore.getState().getPostById(a.id))?.viewerState).toEqual(clean);
  await press('watch.library.clearAll');
  expect(observed).toHaveBeenLastCalledWith(clean, [clean, clean]);
  expect(client.getQueryData(keys.watchVideo('me', b.id, 'es'))).toEqual({
    ...b,
    viewerState: clean,
  });
  expect(client.getQueryData(other)).toEqual(a);
  expect(client.getQueryData(filmKey)).toEqual(film);
  expect(a.viewerState.resumePosition).toBe(63);
  act(() => {
    probe.unmount();
    client.clear();
  });
  for (const item of [a, b])
    expect((await usePostsStore.getState().getPostById(item.id))?.viewerState).toEqual(clean);
});

it('aborts an open confirmation on account change and does not send it even if the reader returns', async () => {
  await mount();
  mockConfirm.mockImplementationOnce(async ({ signal }: { signal: AbortSignal }) => {
    mockReader = 'other';
    notify();
    mockReader = 'me';
    notify();
    expect(signal.aborted).toBe(true);
    return true;
  });
  await press('watch.library.clearAll');
  expect(mockDelete).not.toHaveBeenCalled();
  expect(links()).toHaveLength(2);
  expect(mockToast).not.toHaveBeenCalled();
});

it('does not write an old account’s response back after account reset', async () => {
  await mount();
  mockDelete.mockImplementationOnce(async () => {
    mockReader = 'other';
    notify();
    client.clear();
    memUpsertPost(cachedVideo('p1'));
    return { data: undefined };
  });
  await press('watch.library.clearAll');
  expect(mockDelete.mock.calls[0][1].signal.aborted).toBe(true);
  expect(await usePostsStore.getState().getPostById('p1')).toEqual(cachedVideo('p1'));
  expect(client.getQueryData(keys.watchHistoryCleared('me'))).toBeUndefined();
  expect(client.getQueryData(keys.watchHistoryCleared('other'))).toBeUndefined();
  expect(mockToast).not.toHaveBeenCalled();
});
