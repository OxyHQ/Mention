import TestRenderer, { act } from 'react-test-renderer';
import { View } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StoryViewer } from '@oxy.so/bloom/chat-people';
import { StoryRing } from '@oxy.so/bloom/chat-indicators';
import { Loading } from '@oxy.so/bloom/loading';
import { ProfileHeader } from '@/components/Profile/ProfileHeader';
import { ZoomableAvatar } from '@/components/ZoomableAvatar';
import { LiveAvatar } from '@/components/ui/LiveAvatar';
import { EmptyState } from '@/components/common/EmptyState';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import StoryLinkScreen from '@/app/(app)/stories/[id]';
import { updateStoryItem } from '../storyActionService';

const mockGet = jest.fn();
const mockFollow = jest.fn();
const mockUnfollow = jest.fn();
const mockPublic = jest.fn();
const mockPost = jest.fn();
const mockRouter = { replace: jest.fn(), push: jest.fn(), canGoBack: jest.fn(), back: jest.fn() };
let mockId: unknown;
let mockVisible = true;
let mockLive = false;
let mockEpoch = 0;
const mockAuth = {
  oxyServices: { http: { getSessionEpoch: () => mockEpoch } },
  user: { id: 'reader' } as { id: string } | null,
  canUsePrivateApi: true,
  isAuthenticated: true,
  isAuthResolved: true,
  isPrivateApiPending: false,
};
jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
  publicClient: { get: (...args: unknown[]) => mockPublic(...args) },
}));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
jest.mock('@/lib/playbackSession', () => ({
  playbackSession: { hasOther: () => false, claim: jest.fn() },
}));
jest.mock('expo-audio', () => ({ createAudioPlayer: jest.fn() }));
jest.mock('@/lib/navigation/router', () => ({
  useIsFocused: () => true,
  useLocalSearchParams: () => ({ id: mockId }),
  useRouter: () => mockRouter,
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name ? `${key} ${options.name}` : key,
  }),
}));
jest.mock('@/components/SEO', () => ({ SEO: () => null }));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: () => null }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
  useScreenVisible: () => mockVisible,
}));
jest.mock('@oxy.so/bloom/layout', () => ({
  HeaderDockProvider: ({ children }: { children: React.ReactNode }) => children,
  useScrollOffset: () => null,
}));
jest.mock('@oxy.so/bloom/styles', () => ({ useSurfaceFill: () => '#eee' }));
jest.mock('@oxy.so/bloom/button', () => ({
  Button: Object.assign(() => null, { Group: () => null }),
}));
jest.mock('@oxy.so/bloom/chat-indicators', () => ({
  StoryRing: () => null,
  StoryCollection: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@oxy.so/bloom/dialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/hooks', () => ({ useAppForeground: () => true }));
jest.mock('@oxy.so/bloom/locale', () => ({
  useBloomLocale: () => 'en',
  formatRelativeTime: () => 'Now',
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/bloom/chat-people', () => ({
  StoryPresentation: ({
    children,
    onTurn,
    onClose,
  }: import('@oxy.so/bloom/chat-people').StoryPresentationProps) =>
    children({ paused: false, turn: onTurn, close: onClose }),
  StoryViewer: () => null,
}));
jest.mock('@oxy.so/bloom/icons/RiLineChartLine', () => ({ RiLineChartLine: () => null }));
jest.mock('@oxy.so/bloom/icons/RiSettings3Line', () => ({ RiSettings3Line: () => null }));
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: jest.requireActual('react-native').View },
  useSharedValue: () => ({ value: 0 }),
  useDerivedValue: () => ({ value: 0 }),
  useAnimatedStyle: () => ({}),
}));
jest.mock('@/components/ZoomableAvatar', () => ({ ZoomableAvatar: () => null }));
jest.mock('@/components/ui/AccountAvatar', () => ({ AccountAvatar: () => null }));
jest.mock('@/components/ui/LiveAvatar', () => ({ LiveAvatar: () => null }));
jest.mock('@/components/Profile/ProfilePageHeader', () => ({ PROFILE_AVATAR_RING: 4 }));
jest.mock('@/services/feedService', () => ({
  feedService: {
    followFederatedActor: (actor: string) => mockFollow(actor),
    unfollowFederatedActor: (actor: string) => mockUnfollow(actor),
  },
}));
jest.mock('@/components/PresenceIndicator', () => ({ PresenceIndicator: () => null }));
jest.mock('@/components/settings/settingsRoutes', () => ({ requestSettings: jest.fn() }));
jest.mock('@/stores/livePresenceStore', () => ({ useLiveUser: () => ({ isLive: mockLive }) }));
jest.mock('@/utils/openExternalLink', () => ({ openExternalLink: jest.fn() }));
jest.mock('../highlightActions', () => ({ ownStoryActions: jest.fn() }));
jest.mock('../storyMenus', () => ({ showStoryMenu: jest.fn(), showStoryViewers: jest.fn() }));
jest.mock('../StoryMedia', () => ({ StoryMedia: () => null, StoryLayers: () => null }));

const profileKey = viewerQueryKeys.profileStories('reader', 'author');
const linkKey = viewerQueryKeys.storyLink('reader', 'second');
const trayKey = viewerQueryKeys.storyTray('reader');
const viewer = () => root.root.findByType(StoryViewer).props;
const ring = () => root.root.findByType(StoryRing).props;
const unavailable = () => root.root.findByType(EmptyState).props;
let root: TestRenderer.ReactTestRenderer;
let client: QueryClient;

function frame(id: string, seen = false, audience = 'everyone', expires = 40_000) {
  return {
    id,
    kind: 'text',
    text: id,
    seen,
    audience,
    overlays: [],
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + expires).toISOString(),
  };
}
function reel(items = [frame('first', true), frame('second')], author = 'author') {
  return {
    user: { id: author, username: author, name: { displayName: 'Artist' } },
    isOwn: author === mockAuth.user?.id,
    items,
  };
}
function link(items = [frame('first'), frame('second')]) {
  return { data: { story: items.find((item) => item.id === mockId), reel: reel(items) } };
}
function reader(id: string | null) {
  mockEpoch++;
  mockAuth.user = id ? { id } : null;
  mockAuth.isAuthenticated = mockAuth.canUsePrivateApi = Boolean(id);
  signInAs(id);
}
function profile(author = 'author', federated = false, publication = false) {
  return (
    <ProfileHeader
      profileId={author}
      isOwnProfile={author === mockAuth.user?.id}
      isFederated={federated}
      publicationIdentity={publication ? <View /> : undefined}
      FollowButtonComponent={() => null}
    />
  );
}
function tree(screen: React.ReactNode) {
  return (
    <QueryClientProvider client={client}>
      <PostingAccessContext.Provider value={{ canPost: true, appealUrl: null }}>
        {screen}
      </PostingAccessContext.Provider>
    </QueryClientProvider>
  );
}

async function mount(screen = <StoryLinkScreen />) {
  await act(async () => {
    root = TestRenderer.create(tree(screen));
  });
  await settle();
}
async function settle() {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(2);
  });
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.resetAllMocks();
  mockGet.mockReset();
  mockPublic.mockReset();
  mockPost.mockResolvedValue({});
  mockId = 'second';
  mockLive = false;
  mockVisible = true;
  mockAuth.isAuthResolved = true;
  mockAuth.isPrivateApiPending = false;
  reader('reader');
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root?.unmount());
  client.clear();
  signOutForTests();
  jest.useRealTimers();
});

it('opens exactly the linked frame, keeps its siblings and replaces the closed link with its author', async () => {
  const data = link();
  mockGet.mockResolvedValueOnce(data);
  const another = viewerQueryKeys.storyLink('other', 'second');
  const rooms = [{ id: 'room' }];
  client.setQueryData(viewerQueryKeys.storyRooms('reader'), rooms);
  for (const key of [another, profileKey, trayKey]) client.setQueryData(key, [data.data.reel]);
  await mount();
  expect(mockGet).toHaveBeenCalledWith('/stories/second', { signal: expect.any(AbortSignal) });
  expect(mockPublic).not.toHaveBeenCalled();
  expect(viewer().index).toBe(1);
  expect(viewer().stories.map((entry: { id: string }) => entry.id)).toEqual(['first', 'second']);
  expect(viewer().onLike).toEqual(expect.any(Function));
  act(() => viewer().onPrevious());
  expect(viewer().index).toBe(0);
  act(() => viewer().onClose());
  await settle();
  expect(mockRouter.replace).toHaveBeenCalledWith('/@author');
  expect(root.root.findAllByType(EmptyState)).toHaveLength(0);
  expect(mockPost).toHaveBeenCalledWith(
    '/stories/seen',
    { ids: ['second', 'first'] },
    { signal: expect.any(AbortSignal) },
  );
  for (const key of [profileKey, trayKey, linkKey]) {
    expect(client.getQueryData(key)).toMatchObject([{ items: [{ seen: true }, { seen: true }] }]);
  }
  expect(client.getQueryData(viewerQueryKeys.storyRooms('reader'))).toBe(rooms);
  expect(client.getQueryData(another)).toEqual([data.data.reel]);
  expect(client.getQueryData(another)).toMatchObject([
    { items: [{ seen: false }, { seen: false }] },
  ]);
});

it('uses only the public link when signed out and offers no actions or receipts', async () => {
  reader(null);
  client.setQueryData(linkKey, [reel([frame('private')])]);
  mockPublic.mockResolvedValueOnce(link([frame('first', false, 'followers'), frame('second')]));
  await mount();
  expect(mockPublic).toHaveBeenCalledWith('/stories/second', { signal: expect.any(AbortSignal) });
  expect(mockGet).not.toHaveBeenCalled();
  expect(viewer().index).toBe(0);
  expect(viewer().stories).toHaveLength(1);
  for (const action of ['onMore', 'onLike', 'onViewers', 'onReplySend'])
    expect(viewer()[action]).toBeUndefined();
  act(() => viewer().onNext());
  await act(async () => {
    await jest.advanceTimersByTimeAsync(2000);
  });
  expect(mockRouter.replace).toHaveBeenCalledWith('/@author');
  expect(mockPost).not.toHaveBeenCalled();
  expect(client.getQueryData(linkKey)).toMatchObject([{ items: [{ id: 'private', seen: false }] }]);
});

it.each(['private', 'wrong frame', 'missing reel', 'expired', 'removed', 'wrong owner'])(
  'never opens a substitute frame for an inaccessible public address (%s)',
  async (reason) => {
    reader(null);
    const second = frame(
      'second',
      false,
      reason === 'private' ? 'close_friends' : 'everyone',
      reason === 'expired' ? -100 : 2000,
    );
    const group = reel([frame('first'), second]);
    if (reason === 'removed') group.items.pop();
    if (reason === 'wrong owner') group.isOwn = true;
    mockPublic.mockResolvedValueOnce({
      data: {
        story: reason === 'wrong frame' ? frame('wrong') : second,
        reel: reason === 'missing reel' ? undefined : group,
      },
    });
    await mount();
    expect(root.root.findAllByType(StoryViewer)).toHaveLength(0);
    expect(unavailable().title).toBe('stories.notFound');
    expect(unavailable().error).toBeUndefined();
    expect(mockPost).not.toHaveBeenCalled();
  },
);

it.each([
  ['ambiguous', ['first', 'second']],
  ['collection', 'tray'],
  ['slash', 'x/y'],
  ['traversal', '..'],
  ['missing', undefined],
])('rejects %s paths without making a request', async (_name, id) => {
  mockId = id;
  await mount();
  expect(unavailable().title).toBe('stories.notFound');
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockPublic).not.toHaveBeenCalled();
  unavailable().action.onPress();
  expect(mockRouter.replace).toHaveBeenCalledWith('/');
});

it('waits for permission, never falling back to an anonymous read on session denial', async () => {
  mockAuth.isPrivateApiPending = true;
  await mount();
  expect(root.root.findAllByType(Loading)).toHaveLength(1);
  mockAuth.isPrivateApiPending = false;
  mockAuth.canUsePrivateApi = false;
  act(() => root.update(tree(<StoryLinkScreen />)));
  expect(unavailable().title).toBe('stories.notFound');
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockPublic).not.toHaveBeenCalled();
});

it('does not treat a like or seen mark as permission while the link is loading or after a refusal', async () => {
  client.setQueryData(linkKey, [reel()]);
  let refuse = () => {};
  mockGet.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        refuse = () => reject({ status: 403 });
      }),
  );
  await mount();
  const like = () =>
    updateStoryItem(client, 'reader', 'author', 'first', (entry) => ({ ...entry, liked: true }));
  act(like);
  await settle();
  expect(root.root.findAllByType(StoryViewer)).toHaveLength(0);
  act(refuse);
  await settle();
  expect(unavailable().title).toBe('stories.notFound');
  act(like);
  await settle();
  expect(root.root.findAllByType(StoryViewer)).toHaveLength(0);
  expect(unavailable().title).toBe('stories.notFound');
});

it('retires a link through a batched reader swap even when the same account returns', async () => {
  mockGet.mockResolvedValueOnce(link()).mockRejectedValueOnce({ status: 403 });
  await mount();
  const oldClose = viewer().onClose;
  act(() => {
    reader('other');
    reader('reader');
  });
  await settle();
  act(() => oldClose());
  expect(mockGet).toHaveBeenCalledTimes(2);
  expect(unavailable().title).toBe('stories.notFound');
  expect(mockRouter.replace).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

it('offers retry only for a transient outage, then discards stale frames on a refusal', async () => {
  client.setQueryData(linkKey, [reel()]);
  mockGet
    .mockRejectedValueOnce({ status: 503 })
    .mockResolvedValueOnce(link())
    .mockRejectedValueOnce({ status: 403 });
  await mount();
  expect(root.root.findAllByType(StoryViewer)).toHaveLength(0);
  expect(unavailable().error.message).toBe('stories.loadFailed');
  await act(async () => unavailable().error.onRetry());
  await settle();
  expect(viewer().index).toBe(1);
  await act(async () => client.refetchQueries({ queryKey: linkKey, exact: true }));
  await settle();
  expect(root.root.findAllByType(StoryViewer)).toHaveLength(0);
  expect(unavailable().title).toBe('stories.notFound');
  mockRouter.canGoBack.mockReturnValueOnce(true);
  unavailable().action.onPress();
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
});

it('discards the pending author when a link is replaced, then aborts on a reader switch', async () => {
  let resolveFirst: (value: ReturnType<typeof link>) => void = () => {};
  const old = link();
  mockGet.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveFirst = resolve;
    }),
  );
  mockGet.mockReturnValueOnce(new Promise(() => {}));
  await mount();
  const first = mockGet.mock.calls[0][1].signal;
  mockId = 'third';
  act(() => root.update(tree(<StoryLinkScreen />)));
  expect(first.aborted).toBe(true);
  const second = mockGet.mock.calls[1][1].signal;
  act(() => reader('other'));
  expect(second.aborted).toBe(true);
  resolveFirst(old);
  await settle();
  expect(root.root.findAllByType(StoryViewer)).toHaveLength(0);
  expect(client.getQueryData(linkKey)).toBeUndefined();
  expect(mockRouter.replace).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

it('releases the open frame and its pending receipts on account change', async () => {
  mockGet.mockResolvedValueOnce(link());
  await mount();
  const close = viewer().onClose;
  act(() => reader('other'));
  expect(root.root.findAllByType(StoryViewer)).toHaveLength(0);
  act(() => close());
  await act(async () => {
    await jest.advanceTimersByTimeAsync(2000);
  });
  expect(mockPost).not.toHaveBeenCalled();
  expect(mockRouter.replace).not.toHaveBeenCalled();
});

it.each([false, true])(
  'rings the authorized profile in its original footprint, opens the first unseen frame, and restores zoom at expiry (publication %s)',
  async (publication) => {
    const data = reel([
      frame('first', true, 'everyone', 5000),
      frame('second', false, 'close_friends', 5000),
    ]);
    mockGet.mockResolvedValueOnce({ data: { stories: data } });
    await mount(profile('author', false, publication));
    expect(mockGet).toHaveBeenCalledWith('/stories/users/author', {
      signal: expect.any(AbortSignal),
    });
    expect(mockPublic).not.toHaveBeenCalled();
    expect(root.root.findAllByType(ZoomableAvatar)).toHaveLength(0);
    expect(ring()).toMatchObject({
      state: 'closeFriends',
      accessibilityLabel: 'stories.openProfile Artist',
    });
    expect(ring().size + 2 * (ring().thickness + ring().gap)).toBe(publication ? 90 : 82);
    await act(async () => ring().onPress());
    expect(viewer().index).toBe(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1501);
    });
    expect(mockPost).toHaveBeenCalledWith(
      '/stories/seen',
      { ids: ['second'] },
      { signal: expect.any(AbortSignal) },
    );
    expect(viewer().index).toBe(1);
    expect(ring().state).toBe('seen');
    act(() => viewer().onClose());
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(root.root.findAllByType(StoryViewer)).toHaveLength(0);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(4000);
    });
    expect(root.root.findAllByType(StoryRing)).toHaveLength(0);
    expect(root.root.findByType(ZoomableAvatar).props.size).toBe(publication ? 90 : 82);
  },
);

it('offers the owner a viewer count and no seen writes', async () => {
  mockGet.mockResolvedValueOnce({
    data: {
      stories: reel([{ ...frame('mine'), viewerCount: 7 } as ReturnType<typeof frame>], 'reader'),
    },
  });
  await mount(profile('reader'));
  expect(ring().state).toBe('seen');
  await act(async () => ring().onPress());
  expect(viewer().viewerCount).toBe(7);
  expect(viewer().onViewers).toEqual(expect.any(Function));
  act(() => viewer().onClose());
  await act(async () => {
    await jest.advanceTimersByTimeAsync(2000);
  });
  expect(mockPost).not.toHaveBeenCalled();
});

it('never acts on a remote author during profile hydration and bridges each accepted change once', async () => {
  const actor = 'https://remote.test/author';
  const Follow = () => null;
  const header = (following: boolean) => (
    <ProfileHeader
      profileId="author"
      isFederated
      actorUri={actor}
      isFollowing={following}
      isOwnProfile={false}
      FollowButtonComponent={Follow}
    />
  );
  mockFollow.mockResolvedValue({});
  mockUnfollow.mockResolvedValue({});
  await mount(header(false));
  act(() => root.update(tree(header(true))));
  expect(mockFollow).not.toHaveBeenCalled();
  expect(mockUnfollow).not.toHaveBeenCalled();
  root.root.findByType(Follow).props.onFollowChange(false);
  act(() => root.update(tree(header(false))));
  root.root.findByType(Follow).props.onFollowChange(true);
  expect(mockFollow.mock.calls).toEqual([[actor]]);
  expect(mockUnfollow.mock.calls).toEqual([[actor]]);
  expect(mockGet).not.toHaveBeenCalled();
});

it.each(['guest', 'live', 'pending', 'federated', 'hidden'])(
  'does not read a private profile reel when %s',
  async (reason) => {
    if (reason === 'guest') reader(null);
    if (reason === 'live') mockLive = true;
    if (reason === 'pending') mockAuth.isAuthResolved = false;
    if (reason === 'hidden') mockVisible = false;
    await mount(profile('author', reason === 'federated'));
    expect(root.root.findAllByType(StoryRing)).toHaveLength(0);
    expect(root.root.findAllByType(reason === 'live' ? LiveAvatar : ZoomableAvatar)).toHaveLength(
      1,
    );
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockPublic).not.toHaveBeenCalled();
  },
);

it.each(['denied', 'missing', 'wrong author', 'wrong owner', 'expired'])(
  'keeps the zoomable photo while waiting and for a %s profile result',
  async (reason) => {
    client.setQueryData(profileKey, [reel()]);
    const data = reel();
    if (reason === 'wrong author') data.user.id = 'other';
    if (reason === 'wrong owner') data.isOwn = true;
    if (reason === 'expired') data.items = [frame('past', false, 'everyone', -1)];
    if (reason === 'denied') mockGet.mockRejectedValueOnce({ status: 403 });
    else mockGet.mockResolvedValueOnce({ data: { stories: reason === 'missing' ? null : data } });
    await mount(profile());
    expect(root.root.findAllByType(StoryRing)).toHaveLength(0);
    expect(root.root.findAllByType(ZoomableAvatar)).toHaveLength(1);
    expect(mockPublic).not.toHaveBeenCalled();
    expect(mockPost).not.toHaveBeenCalled();
  },
);

it('keeps a cached profile private until a fresh response and cancels the read on hiding', async () => {
  client.setQueryData(profileKey, [reel()]);
  mockGet.mockReturnValueOnce(new Promise(() => {}));
  await mount(profile());
  expect(root.root.findAllByType(StoryRing)).toHaveLength(0);
  const signal = mockGet.mock.calls[0][1].signal;
  mockVisible = false;
  act(() => root.update(tree(profile())));
  expect(signal.aborted).toBe(true);
  expect(mockPost).not.toHaveBeenCalled();
});
