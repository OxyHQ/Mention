import TestRenderer, { act } from 'react-test-renderer';

import { useProfileMediaFeed } from '../useProfileMediaFeed';

/**
 * A profile grid whose first page the server emptied for this viewer reads on,
 * and falls back to the posts feed only once the filtered one has ended empty.
 */
type Feed = { items: unknown[]; isLoading: boolean; hasMore: boolean; nextCursor?: string };
const mockFetch = jest.fn();
const mockFeeds: Record<string, Feed | undefined> = {};

jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => ({ user: { id: 'reader' } }) }));
jest.mock('@/stores/postsStore', () => ({
  usePostsStore: (selector: (state: unknown) => unknown) => selector({ fetchUserFeed: mockFetch }),
  useUserFeedSelector: (_userId: string, type: string) => mockFeeds[type],
}));

const empty = (nextCursor?: string): Feed => ({
  items: [],
  isLoading: false,
  hasMore: Boolean(nextCursor),
  nextCursor,
});

function Probe() {
  useProfileMediaFeed({ userId: 'author' });
  return null;
}
function mount() {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<Probe />);
  });
  act(() => {
    jest.runOnlyPendingTimers();
  });
  act(() => tree.unmount());
  return mockFetch.mock.calls.map(([, request]) => [request.type, request.cursor]);
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => jest.useRealTimers());
beforeEach(() => {
  jest.useFakeTimers();
  mockFetch.mockClear();
  delete mockFeeds.media;
  delete mockFeeds.posts;
});

it('reads past an empty first page of the media feed', () => {
  mockFeeds.media = empty('next');

  expect(mount()).toEqual([
    ['media', undefined],
    ['media', 'next'],
  ]);
});

it('falls back to the posts feed once the media feed has ended empty', () => {
  mockFeeds.media = empty();

  expect(mount()).toEqual([
    ['media', undefined],
    ['posts', undefined],
  ]);
});

it('reads past an empty page of the fallback too', () => {
  mockFeeds.media = empty();
  mockFeeds.posts = empty('older');

  expect(mount()).toContainEqual(['posts', 'older']);
});
