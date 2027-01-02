import type { FeedType } from '@mention/shared-types';
import { queryClient } from '@/lib/queryClient';
import { isFeedReadStale } from '@/stores/feedStaleness';
import { feedService } from '@/services/feedService';
import { fetchProfileByHandle } from '@/services/profileByHandle';
import { requestFeedPage } from '../feedPageRead';
import { archiveHandles } from '../statCoverage';

jest.mock('@/stores/feedStaleness', () => ({ isFeedReadStale: jest.fn() }));
jest.mock('@/services/feedService', () => ({
  feedService: { getFeed: jest.fn(), getUserFeed: jest.fn() },
}));
jest.mock('@/services/profileByHandle', () => ({ fetchProfileByHandle: jest.fn() }));

const read = feedService.getUserFeed as jest.Mock;
const profile = fetchProfileByHandle as jest.Mock;
const type = 'topicstat|palestine|children' as FeedType;
const filters = { statSourceHandles: 'one@x.com,two@x.com' };
const feed = { type, viewerId: 'viewer', filters };
const post = (id: string, author: string, day = 1, text = 'Children killed in Gaza') => ({
  id,
  user: { id: author },
  content: { text },
  metadata: { createdAt: `2026-11-0${day}T00:00:00.000Z` },
});

beforeEach(() => {
  queryClient.clear();
  jest.resetAllMocks();
  profile.mockImplementation(async (handle: string) => ({
    id: handle.split('@')[0],
    username: handle,
  }));
});

it('keeps the source set stable and only accepts handles in the declared archive', () => {
  expect(
    archiveHandles([
      { platform: 'x', handle: 'Two@x.com' },
      { platform: 'x', handle: 'one@X.COM' },
      { platform: 'x', handle: 'One@x.com' },
      { platform: 'x', handle: 'guest@x.com,other@x.com' },
      { platform: 'x', handle: 'fake@x.com.example.org' },
      { platform: 'mention', handle: 'notx@x.com' },
    ]),
  ).toBe(filters.statSourceHandles);
});

it('combines only matching originals, in date order, before the feed cache is populated', async () => {
  read.mockImplementation(async (author: string) => ({
    items:
      author === 'one'
        ? [
            post('a', 'one'),
            post('a', 'one'),
            post('bystander', 'stranger'),
            post('other-stat', 'one', 2, 'Children attending classes in Gaza'),
            post('other-place', 'one', 3, 'Children killed elsewhere'),
            { ...post('repost', 'one'), repost: { originalPost: post('original', 'stranger') } },
          ]
        : [post('b', 'two', 2)],
  }));
  const { signal } = new AbortController();
  const result = await requestFeedPage(feed, undefined, signal);
  expect(result.items.map(({ id }) => id)).toEqual(['b', 'a']);
  expect(result.totalCount).toBe(2);
  expect(result.hasMore).toBe(false);
  expect(read).toHaveBeenCalledWith('one', { type: 'posts', limit: 100 }, { signal });
  expect(profile).toHaveBeenCalledWith('one@x.com', false, signal);
  expect(feedService.getFeed).not.toHaveBeenCalled();
});

it('never silently fills a missing archive with unrelated accounts or a global feed', async () => {
  profile.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'new', username: 'other@x.com' });
  await expect(requestFeedPage(feed, undefined)).resolves.toMatchObject({ items: [] });
  expect(read).not.toHaveBeenCalled();
  expect(feedService.getFeed).not.toHaveBeenCalled();
});

it('uses available sources on partial failure and preserves retry when all fail', async () => {
  read.mockRejectedValue(new Error('offline')).mockResolvedValueOnce({ items: [post('a', 'one')] });
  await expect(requestFeedPage(feed, undefined)).resolves.toMatchObject({ totalCount: 1 });
  jest.mocked(isFeedReadStale).mockReturnValue(true);
  await expect(requestFeedPage(feed, undefined)).rejects.toThrow('offline');
});

it('does not start author reads after navigating away', async () => {
  const controller = new AbortController();
  profile.mockImplementation(async (handle: string) => {
    controller.abort();
    return { id: 'any', username: handle };
  });
  await expect(requestFeedPage(feed, undefined, controller.signal)).rejects.toBeDefined();
  expect(read).not.toHaveBeenCalled();
});

it('leaves an existing server account feed alone', async () => {
  (feedService.getFeed as jest.Mock).mockResolvedValue({ items: [] });
  await requestFeedPage({ type }, undefined);
  expect(feedService.getFeed).toHaveBeenCalledTimes(1);
  expect(profile).not.toHaveBeenCalled();
});

it('shares recent results between statistics only for the same viewer and still applies each metric', async () => {
  read.mockImplementation(async (author: string) => ({ items: [post(author, author)] }));
  await expect(requestFeedPage(feed, undefined)).resolves.toMatchObject({ totalCount: 2 });
  await expect(
    requestFeedPage({ ...feed, type: 'topicstat|palestine|injured' as FeedType }, undefined),
  ).resolves.toMatchObject({ totalCount: 0 });
  expect(read).toHaveBeenCalledTimes(2);
  await requestFeedPage({ ...feed, viewerId: 'other' }, undefined);
  expect(read).toHaveBeenCalledTimes(4);
  jest.mocked(isFeedReadStale).mockReturnValue(true);
  await requestFeedPage(feed, undefined);
  expect(read).toHaveBeenCalledTimes(6);
});
