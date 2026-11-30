import { queryClient } from '@/lib/queryClient';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { FeedQueryData } from '../feedQueryCache';
import { usePostsStore } from '../postsStore';

/**
 * "Show less like this" takes a post out of the one feed it was said on, in both
 * stores a feed can live in, and leaves it everywhere else.
 */

const mockRemoveFeedItem = jest.fn();

jest.mock('@/services/feedService', () => ({ feedService: {} }));
jest.mock('@/db', () => ({
  upsertPost: jest.fn(),
  upsertPosts: jest.fn(),
  getPostById: () => null,
  updatePost: () => null,
  deletePost: jest.fn(),
  pruneOldPosts: jest.fn(),
  setFeedItems: jest.fn(),
  appendFeedItems: jest.fn(),
  getAllFeedItems: () => [],
  getFeedMeta: () => null,
  clearFeed: jest.fn(),
  addFeedItemAtStart: jest.fn(),
  getFeedKeysForPost: () => [],
  removePostFromAllFeeds: jest.fn(),
  removeFeedItem: (...args: unknown[]) => mockRemoveFeedItem(...args),
  buildFeedKey: (type: string, userId?: string) => (userId ? `user:${userId}:${type}` : type),
  getDb: () => null,
  rowToFeedItem: (row: unknown) => row,
  clearAllCachedData: jest.fn(),
}));
jest.mock('@/services/echoGuard', () => ({ markLocalAction: jest.fn() }));
jest.mock('@/lib/actorCache', () => ({
  actorWriter: () => ({ cacheActors: () => {}, cacheActor: () => {} }),
}));
jest.mock('@/lib/precacheActorsFromPosts', () => ({ precacheActorsFromPosts: jest.fn() }));

const data = () =>
  ({
    pages: [{ items: [{ id: 'tapped' }, { id: 'kept' }], hasMore: false, pending: false }],
    pageParams: [undefined],
  }) as unknown as FeedQueryData;

const idsOf = (key: readonly unknown[]) =>
  queryClient.getQueryData<FeedQueryData>(key)?.pages[0].items.map((item) => item.id);

beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
});
afterAll(() => queryClient.clear());

it('removes it from that feed alone', () => {
  const dismissed = viewerQueryKeys.feed('viewer-a', 'for_you');
  const elsewhere = [
    viewerQueryKeys.feed('viewer-a', 'following'),
    viewerQueryKeys.feed('viewer-a', 'explore'),
    // A profile's feed of the same type is the reader's own choice.
    viewerQueryKeys.feed('viewer-a', 'for_you', 'someone'),
  ];
  for (const key of [dismissed, ...elsewhere]) queryClient.setQueryData(key, data());

  usePostsStore.getState().removePostLocally('tapped', 'for_you');

  expect(idsOf(dismissed)).toEqual(['kept']);
  for (const key of elsewhere) expect(idsOf(key)).toEqual(['tapped', 'kept']);
  expect(mockRemoveFeedItem).toHaveBeenCalledWith('for_you', 'tapped');
});

it('removes a repost of it and keeps a post that quotes it', () => {
  const key = viewerQueryKeys.feed('viewer-a', 'for_you');
  queryClient.setQueryData(key, {
    pages: [
      {
        items: [
          {
            id: 'repost',
            originalPost: { id: 'tapped' },
            repost: { originalPost: { id: 'tapped' } },
          },
          { id: 'quote', originalPost: { id: 'tapped' }, quotedPost: { id: 'tapped' } },
          { id: 'tapped' },
        ],
        hasMore: false,
        pending: false,
      },
    ],
    pageParams: [undefined],
  } as unknown as FeedQueryData);

  usePostsStore.getState().removePostLocally('tapped', 'for_you');

  expect(idsOf(key)).toEqual(['quote']);
});
