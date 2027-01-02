import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StoriesRow } from '@oxy.so/bloom/chat-list';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { authenticatedClient } from '@/utils/api';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { liveRoomRuntimeController } from '@/context/LiveRoomContext';
import { useLiveRoomsStore } from '@/stores/liveRoomsStore';
import { followingRooms } from '../followingRooms';
import HomeStories from '../HomeStories';

const mockAuth = {
  user: { id: 'me', username: 'Me' },
  canUsePrivateApi: true,
  isAuthResolved: true,
  isPrivateApiPending: false,
  oxyServices: {
    assets: { renderUrl: (id: string) => `https://assets.test/${id}` },
    users: { getMany: jest.fn() },
  },
};
const mockGetRooms = jest.fn();
const mockPrewarm = jest.fn();
const mockReleaseRooms = jest.fn();
const mockWatchRooms = jest.fn((..._args: unknown[]) => mockReleaseRooms);
const mockProfiles = new Map<string, object>();
let mockVisible = true;
jest.mock('@oxy.so/bloom/chat-indicators', () => ({
  StoryCollection: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@react-native-async-storage/async-storage', () => ({ removeItem: jest.fn() }));
jest.mock('@/lib/syraApi', () => ({
  syraLinkedClient: { get: (...args: unknown[]) => mockGetRooms(...args) },
}));
jest.mock('../followingRoomSignals', () => ({
  watchFollowingRooms: (...args: unknown[]) => mockWatchRooms(...args),
}));
jest.mock('@/utils/userEnrichment', () => ({
  prewarmUsersByIds: (...args: unknown[]) => mockPrewarm(...args),
}));
jest.mock('@oxy.so/bloom-data', () => ({
  ...jest.requireActual('@oxy.so/bloom-data'),
  useEntities: (_user: unknown, ids: string[]) => ids.map((id) => mockProfiles.get(id)),
}));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn() },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => mockAuth,
  User: {},
}));
const mockOpen = jest.fn();
let mockNative = true;
jest.mock('../storyCreation', () => ({
  get storyCreation() {
    return mockNative ? { open: mockOpen } : null;
  },
}));
type DialogProps = React.ComponentProps<typeof import('../StoryDialog').default>;
const mockDialog = jest.fn((_props: DialogProps) => null);
jest.mock('../StoryDialog', () => ({
  __esModule: true,
  default: (props: DialogProps) => mockDialog(props),
}));
jest.mock('@oxy.so/bloom/chat-list', () => ({ StoriesRow: () => null }));
jest.mock('@oxy.so/bloom/screen', () => ({ useScreenVisible: () => mockVisible }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { name: string; count: number }) =>
      values ? `${key} ${values.name} ${values.count}` : key,
  }),
}));

function entry(id: string, expires: number, seen = false) {
  return {
    user: { id, name: { displayName: id } },
    items: [
      {
        id: `${id}-first`,
        kind: 'text',
        audience: 'close_friends',
        expiresAt: new Date(Date.now() + expires).toISOString(),
        seen,
      },
    ],
    isOwn: id === 'me',
  };
}

let root: TestRenderer.ReactTestRenderer;
let client: QueryClient;
const tray = () => root.root.findByType(StoriesRow).props;
function home(canPost: boolean) {
  return (
    <QueryClientProvider client={client}>
      <PostingAccessContext.Provider value={{ canPost, appealUrl: null }}>
        <HomeStories viewer="me" />
      </PostingAccessContext.Provider>
    </QueryClientProvider>
  );
}
function mount(entries: ReturnType<typeof entry>[] | null, canPost = true, rooms: unknown = []) {
  // Start with a fresh response in the viewer's cache. All time passing below
  // happens offline, without a refetch or another server round trip.
  if (entries) client.setQueryData(viewerQueryKeys.storyTray('me'), entries);
  if (rooms) client.setQueryData(viewerQueryKeys.storyRooms('me'), followingRooms(rooms));
  act(() => {
    root = TestRenderer.create(home(canPost));
  });
}

beforeEach(() => {
  mockNative = true;
  mockVisible = true;
  mockAuth.isAuthResolved = true;
  mockAuth.isPrivateApiPending = false;
  mockAuth.canUsePrivateApi = true;
  mockProfiles.clear();
  mockPrewarm.mockResolvedValue([]);
  mockGetRooms.mockReset();
  useLiveRoomsStore.setState({ hiddenRoomIds: [] });
  jest.useFakeTimers();
  signInAs('me');
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
});
afterEach(() => {
  act(() => root.unmount());
  liveRoomRuntimeController.resetViewerState();
  client.clear();
  signOutForTests();
  jest.useRealTimers();
  jest.clearAllMocks();
});

it.each(['web', 'restricted'])('renders the read-only XL tray in server order for %s', (mode) => {
  mockNative = mode !== 'web';
  mount(
    [entry('me', 2000), entry('seen', 4000, true), entry('circle', 5000)],
    mode !== 'restricted',
  );
  expect(tray()).toMatchObject({
    size: 'xl',
    seenLast: false,
    own: { name: 'me', canAdd: false, state: 'seen' },
    stories: [
      { id: 'seen', state: 'seen' },
      { id: 'circle', state: 'closeFriends' },
    ],
  });
  expect(tray().onOwnPress).toEqual(expect.any(Function));
  expect(tray().onOwnAddPress).toBeUndefined();
  act(() => jest.advanceTimersByTime(2000));
  expect(tray().own).toMatchObject({ name: 'Me', canAdd: false, state: 'none' });
  expect(tray().onOwnPress).toBeUndefined();
  act(() => jest.advanceTimersByTime(3000));
  expect(root.root.findAllByType(StoriesRow)).toHaveLength(0);
  expect(authenticatedClient.get).not.toHaveBeenCalled();
  expect(authenticatedClient.post).not.toHaveBeenCalled();
});

it('offers the first story when the native tray is empty and never posts on opening', () => {
  mount([]);
  expect(tray().own).toMatchObject({ canAdd: true, state: 'none' });
  expect(tray().onOwnAddPress).toBeUndefined();
  act(() => tray().onOwnPress());
  expect(mockOpen).toHaveBeenCalledWith('me');
  expect(authenticatedClient.post).not.toHaveBeenCalled();
});

it('keeps viewing separate from the add button while the reader has a story', async () => {
  mount([entry('me', 2000)]);
  expect(tray().own).toMatchObject({ canAdd: true, state: 'seen' });
  act(() => tray().onOwnAddPress());
  expect(mockOpen).toHaveBeenCalledTimes(1);
  await act(async () => tray().onOwnPress());
  expect(mockDialog).toHaveBeenCalled();
  expect(mockOpen).toHaveBeenCalledTimes(1);
  expect(authenticatedClient.post).not.toHaveBeenCalled();
});

it('removes cached stories immediately when the active account changes', () => {
  mockNative = false;
  mount([entry('friends-only', 3000)]);
  expect(tray().stories).toHaveLength(1);
  act(() => signInAs('another-account'));
  expect(root.root.findAllByType(StoriesRow)).toHaveLength(0);
  expect(authenticatedClient.get).not.toHaveBeenCalled();
  expect(authenticatedClient.post).not.toHaveBeenCalled();
});

const room = {
  _id: 'room-a',
  status: 'live',
  title: '  Books  ',
  host: 'host',
  speakers: ['speaker', 'host', 'speaker'],
  participants: ['host', 'speaker', 'listener'],
};

it('opens at the first unseen frame and keeps seen receipts and publishing separate from rooms and other readers', async () => {
  const friend = entry('friend', 20000, true);
  friend.items.push({ ...friend.items[0], id: 'unseen', seen: false });
  const stories = [friend, entry('another', 20000)];
  const other = viewerQueryKeys.storyTray('other');
  client.setQueryData(other, stories);
  mount(stories, true, [room]);
  const roomKey = viewerQueryKeys.storyRooms('me');
  const savedRooms = client.getQueryData(roomKey);
  await act(async () => tray().onStoryPress('friend'));
  const { position, onSeen, select } = mockDialog.mock.calls[0][0];
  expect(position.item.id).toBe('unseen');
  expect(position.next).toEqual({ author: 'another', item: 'another-first' });
  (authenticatedClient.post as jest.Mock).mockResolvedValueOnce({});
  await act(async () => {
    onSeen?.(position.item);
    onSeen?.(position.item);
    select(null);
    await jest.advanceTimersByTimeAsync(1501);
  });
  expect(authenticatedClient.post).toHaveBeenCalledTimes(1);
  expect(authenticatedClient.post).toHaveBeenCalledWith(
    '/stories/seen',
    { ids: ['unseen'] },
    { signal: expect.any(AbortSignal) },
  );
  expect(tray().stories[0].state).toBe('seen');
  expect(client.getQueryData(other)).toBe(stories);
  expect(friend.items[1].seen).toBe(false);
  expect(client.getQueryData(roomKey)).toBe(savedRooms);
  // Publishing invalidates the exact story list. Refreshing Home uses its prefix.
  (authenticatedClient.get as jest.Mock).mockResolvedValueOnce({ data: { users: [] } });
  await act(async () => {
    await client.invalidateQueries({ queryKey: viewerQueryKeys.storyTray('me'), exact: true });
    await jest.advanceTimersByTimeAsync(1);
  });
  expect(tray().stories).toHaveLength(0);
  expect(tray().rooms[0].id).toBe('room-a');
  expect(mockGetRooms).not.toHaveBeenCalled();
  expect(client.getQueryData(other)).toBe(stories);
});

it('rechecks both lists on returning from a hidden feed without polling or blanking cached stories', async () => {
  mount([entry('friend', 30000)], true, [room]);
  mockVisible = false;
  act(() => root.update(home(true)));
  expect(mockReleaseRooms).toHaveBeenCalledTimes(1);
  act(() => jest.advanceTimersByTime(10000));
  expect(mockGetRooms).not.toHaveBeenCalled();
  expect(authenticatedClient.get).not.toHaveBeenCalled();
  mockVisible = true;
  mockGetRooms.mockResolvedValueOnce({ rooms: [] });
  (authenticatedClient.get as jest.Mock).mockResolvedValueOnce({ data: { users: [] } });
  act(() => root.update(home(true)));
  expect(tray().stories[0].id).toBe('friend');
  await act(async () => jest.advanceTimersByTimeAsync(1));
  expect(tray().stories).toHaveLength(0);
  expect(tray().rooms).toHaveLength(0);
  expect(mockWatchRooms).toHaveBeenCalledTimes(2);
  expect(authenticatedClient.get).toHaveBeenCalledTimes(1);
  expect(mockGetRooms).toHaveBeenCalledTimes(1);
});

it.each(['signed-out', 'pending', 'unresolved', 'hidden', 'different viewer'])(
  'does not observe rooms, warm profiles or render private content while %s',
  (state) => {
    if (state === 'signed-out') mockAuth.canUsePrivateApi = false;
    if (state === 'pending') mockAuth.isPrivateApiPending = true;
    if (state === 'unresolved') mockAuth.isAuthResolved = false;
    if (state === 'hidden') mockVisible = false;
    if (state === 'different viewer') signInAs('other');
    mount(null, true, null);
    expect(root.root.findAllByType(StoriesRow)).toHaveLength(0);
    expect(mockGetRooms).not.toHaveBeenCalled();
    expect(mockWatchRooms).not.toHaveBeenCalled();
    expect(mockPrewarm).not.toHaveBeenCalled();
    expect(authenticatedClient.get).not.toHaveBeenCalled();
  },
);

it('holds XL geometry with the shared skeleton while the tray is loading', () => {
  (authenticatedClient.get as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
  mount(null, true, [room]);
  expect(tray()).toMatchObject({
    size: 'xl',
    loading: true,
    stories: [],
    accessibilityLabel: 'stories.loading',
  });
  expect(tray().onOwnPress).toBeUndefined();
});

it('shows only followed rooms after the read-only own tile on web and opens the real room controller on demand', () => {
  mockNative = false;
  mockProfiles.set('host', { name: { displayName: ' Host ' }, avatar: 'photo' });
  mockProfiles.set('speaker', { username: 'Guest' });
  mount([], true, [
    room,
    room,
    { ...room, _id: 'room-b', title: '', host: 'speaker', speakers: [] },
  ]);
  expect(mockPrewarm).toHaveBeenCalledTimes(1);
  expect(mockPrewarm.mock.calls[0][0]).toEqual(['host', 'speaker']);
  expect(tray().stories).toEqual([]);
  expect(tray().own).toMatchObject({ canAdd: false, state: 'none' });
  expect(tray().rooms).toMatchObject([
    {
      id: 'room-a',
      title: 'Books',
      count: 3,
      people: [
        { id: 'host', name: 'Host', uri: 'https://assets.test/photo' },
        { id: 'speaker', name: 'Guest' },
      ],
    },
    { id: 'room-b', count: 3, people: [{ id: 'speaker', name: 'Guest' }] },
  ]);
  expect(tray().roomLabel(tray().rooms[0])).toBe('stories.liveRoomLabel Books 3');
  expect(tray().roomLabel(tray().rooms[1])).toBe('stories.liveRoomLabel Guest 3');
  act(() => tray().onRoomPress('missing'));
  expect(liveRoomRuntimeController.getSnapshot().runtimeRequested).toBe(false);
  act(() => tray().onRoomPress('room-a'));
  expect(liveRoomRuntimeController.getSnapshot().activeRoomId).toBe('room-a');
  expect(mockOpen).not.toHaveBeenCalled();
  expect(mockDialog).not.toHaveBeenCalled();
});

it('removes a hidden room immediately without starting a new read', () => {
  mockNative = false;
  mount([], true, [room]);
  expect(tray().rooms).toHaveLength(1);
  act(() => useLiveRoomsStore.getState().hideRoom('room-a'));
  expect(root.root.findAllByType(StoriesRow)).toHaveLength(0);
  expect(mockGetRooms).not.toHaveBeenCalled();
});

it('binds a fresh socket and catches up on missed rooms after the linked session renews', async () => {
  mount([], true, [room]);
  const renew = mockWatchRooms.mock.calls[0][3] as () => void;
  mockGetRooms.mockResolvedValueOnce({ rooms: [] });
  act(() => renew());
  await act(async () => jest.advanceTimersByTimeAsync(1));
  expect(mockReleaseRooms).toHaveBeenCalledTimes(1);
  expect(mockWatchRooms).toHaveBeenCalledTimes(2);
  expect(mockGetRooms).toHaveBeenCalledTimes(1);
  expect(tray().rooms).toHaveLength(0);
  expect(authenticatedClient.get).not.toHaveBeenCalled();
});

it('drops observers and ignores a delayed room or composer press after an account switch', () => {
  mount([], true, [room]);
  const { onRoomPress, onOwnPress } = tray();
  act(() => signInAs('other'));
  expect(mockReleaseRooms).toHaveBeenCalledTimes(1);
  act(() => {
    onRoomPress('room-a');
    onOwnPress();
  });
  expect(mockOpen).not.toHaveBeenCalled();
  expect(liveRoomRuntimeController.getSnapshot().runtimeRequested).toBe(false);
});

it('keeps the last good room listing on failure, rereads only rooms on signals and both lists on Home refresh', async () => {
  const stories = [entry('friend', 10000)];
  mount(stories, false, [room]);
  const refreshRooms = mockWatchRooms.mock.calls[0][2] as () => void;
  mockGetRooms.mockRejectedValueOnce(new Error('offline'));
  await act(async () => refreshRooms());
  expect(client.getQueryState(viewerQueryKeys.storyRooms('me'))?.status).toBe('error');
  expect(tray().rooms).toHaveLength(1);
  expect(authenticatedClient.get).not.toHaveBeenCalled();
  mockGetRooms.mockResolvedValueOnce({ rooms: [] });
  await act(async () => {
    refreshRooms();
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(tray().rooms).toHaveLength(0);
  expect(tray().stories[0].id).toBe('friend');
  expect(authenticatedClient.get).not.toHaveBeenCalled();
  (authenticatedClient.get as jest.Mock).mockResolvedValueOnce({ data: { users: stories } });
  mockGetRooms.mockResolvedValueOnce({ rooms: [room] });
  await act(async () => {
    await client.refetchQueries({ queryKey: viewerQueryKeys.storyTray('me'), type: 'active' });
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(mockGetRooms).toHaveBeenCalledTimes(3);
  expect(authenticatedClient.get).toHaveBeenCalledTimes(1);
  expect(tray().rooms).toHaveLength(1);
  expect(tray().stories[0].id).toBe('friend');
});
