import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StoriesRow } from '@oxy.so/bloom/chat-list';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { authenticatedClient } from '@/utils/api';
import { PostingAccessContext } from '@/hooks/useCanPost';
import HomeStories from '../HomeStories';

jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn() },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: 'me', username: 'Me' }, canUsePrivateApi: true }),
}));
const mockOpen = jest.fn();
let mockNative = true;
jest.mock('../storyCreation', () => ({
  get storyCreation() {
    return mockNative ? { open: mockOpen } : null;
  },
}));
const mockDialog = jest.fn(() => null);
jest.mock('../StoryDialog', () => ({
  __esModule: true,
  default: () => mockDialog(),
}));
jest.mock('@oxy.so/bloom/chat-list', () => ({ StoriesRow: () => null }));
jest.mock('@oxy.so/bloom/screen', () => ({ useScreenVisible: () => true }));
jest.mock('@oxy.so/bloom/skeleton', () => ({ Region: () => null, Circle: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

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
function mount(entries: ReturnType<typeof entry>[], canPost = true) {
  // Start with a fresh response in the viewer's cache. All time passing below
  // happens offline, without a refetch or another server round trip.
  client.setQueryData(viewerQueryKeys.storyTray('me'), entries);
  act(() => {
    root = TestRenderer.create(
      <QueryClientProvider client={client}>
        <PostingAccessContext.Provider value={{ canPost, appealUrl: null }}>
          <HomeStories viewer="me" />
        </PostingAccessContext.Provider>
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  mockNative = true;
  jest.useFakeTimers();
  signInAs('me');
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
});
afterEach(() => {
  act(() => root.unmount());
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
