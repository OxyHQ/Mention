import TestRenderer from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PostVisibility } from '@mention/shared-types/post';
import { useProfileMediaFeed } from '@/components/Profile/useProfileMediaFeed';
import { useAdvancePastEmptyPages } from '@/hooks/useAdvancePastEmptyPages';
import { useFeedState } from '@/hooks/useFeedState';
import { usePostsStore } from '../postsStore';

/**
 * Reading past empty pages, on the REAL store.
 *
 * The server can empty a page after taking it and still hand back the next
 * cursor. The store has to keep that cursor and tell its readers, or every
 * further read asks for the same page again.
 */
const mockFeedService = { getFeed: jest.fn(), getUserFeed: jest.fn() };
jest.mock('@/services/feedService', () => ({
  feedService: {
    getFeed: (...args: unknown[]) => mockFeedService.getFeed(...args),
    getUserFeed: (...args: unknown[]) => mockFeedService.getUserFeed(...args),
  },
}));
// The in-memory tables stand in for SQLite, which has no engine under jest.
jest.mock('@/db/database', () => jest.requireActual('@/db/database.web'));
// The store-backed half of `useFeedState`, which a device with SQLite uses.
jest.mock('@/utils/feedMemoryMode', () => ({ resolveUseMemoryFeed: () => false }));
jest.mock('@/services/socketService', () => ({
  socketService: { subscribeToFeedUpdates: () => () => undefined },
}));
jest.mock('@/services/echoGuard', () => ({ markLocalAction: jest.fn() }));
jest.mock('@/lib/queryClient', () => ({ queryClient: {} }));
jest.mock('@oxy.so/services/ui/client', () => ({
  ...require('@/test-support/oxyUsers').oxyUsers,
  useAuth: () => ({ user: { id: 'reader' } }),
}));
jest.mock('@/lib/precacheActorsFromPosts', () => ({ precacheActorsFromPosts: jest.fn() }));
jest.mock('@oxy.so/core/logger', () => ({
  ...jest.requireActual('@oxy.so/core/logger'),
  createLogger: () => ({ debug: jest.fn(), error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}));

const found = {
  id: 'found',
  content: { text: 'found' },
  attachments: {},
  user: { id: 'author', username: 'author', name: {} },
  engagement: {},
  viewerState: {},
  permissions: {},
  metadata: { visibility: PostVisibility.PUBLIC, createdAt: '2026-01-01T00:00:00.000Z' },
};

/** Empty pages `1..empty`, each naming the next, then one post. */
function serve(empty: number) {
  return async (...args: unknown[]) => {
    const request = args.find(
      (arg) => typeof arg === 'object' && arg !== null && 'type' in arg,
    ) as { cursor?: string };
    const page = request.cursor ? Number(request.cursor.slice(1)) : 0;
    return page < empty
      ? { items: [], hasMore: true, nextCursor: `c${page + 1}` }
      : { items: [found], hasMore: false };
  };
}
const cursors = (mock: jest.Mock, argument: number) =>
  mock.mock.calls.map((call) => call[argument].cursor);

let tree: TestRenderer.ReactTestRenderer | undefined;
/**
 * Mounted WITHOUT `act`, on a concurrent root: renders and effects are scheduled
 * as the app schedules them, between the store's write and the caller's own
 * continuation. `act` would queue them all behind that continuation.
 */
async function mount(element: React.ReactElement) {
  const options = { unstable_isConcurrent: true } as unknown as TestRenderer.TestRendererOptions;
  tree = TestRenderer.create(
    <QueryClientProvider client={new QueryClient()}>{element}</QueryClientProvider>,
    options,
  );
  // Each page arrives, renders and asks for the next on its own turn.
  for (let turn = 0; turn < 50; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});
beforeEach(() => {
  jest.clearAllMocks();
  usePostsStore.getState().resetViewerState({ clearCachedData: true });
});
afterEach(() => {
  tree?.unmount();
  tree = undefined;
});

it('walks a profile grid past empty pages to the posts', async () => {
  mockFeedService.getUserFeed.mockImplementation(serve(3));
  let shown: string[] = [];
  function Grid() {
    shown = useProfileMediaFeed({ userId: 'author' }).items.map((item) => item.id);
    return null;
  }

  await mount(<Grid />);

  expect(cursors(mockFeedService.getUserFeed, 1)).toEqual([undefined, 'c1', 'c2', 'c3']);
  expect(shown).toEqual(['found']);
});

it('stops a profile grid after its budget, never asking for a page twice', async () => {
  mockFeedService.getUserFeed.mockImplementation(serve(99));
  function Grid() {
    useProfileMediaFeed({ userId: 'author' });
    return null;
  }

  await mount(<Grid />);

  expect(cursors(mockFeedService.getUserFeed, 1)).toEqual([undefined, 'c1', 'c2', 'c3', 'c4']);
});

it.each([
  ['a home timeline', undefined],
  ['a profile feed', 'author'],
])('walks %s held in the store past empty pages to the posts', async (_label, userId) => {
  mockFeedService.getFeed.mockImplementation(serve(3));
  mockFeedService.getUserFeed.mockImplementation(serve(3));
  let shown: string[] = [];
  function List() {
    const feed = useFeedState({
      type: userId ? 'posts' : 'following',
      userId,
      useScoped: false,
      isAuthenticated: true,
      currentUserId: 'reader',
    });
    shown = feed.items.map((item) => item.id);
    useAdvancePastEmptyPages({
      feedKey: feed.feedScrollKey,
      empty: feed.items.length === 0,
      hasMore: feed.hasMore,
      isLoading: feed.isLoading,
      failed: Boolean(feed.error),
      loadMore: feed.loadMore,
    });
    return null;
  }

  await mount(<List />);

  const requested = userId
    ? cursors(mockFeedService.getUserFeed, 1)
    : cursors(mockFeedService.getFeed, 0);
  expect(requested).toEqual([undefined, 'c1', 'c2', 'c3']);
  expect(shown).toEqual(['found']);
});
