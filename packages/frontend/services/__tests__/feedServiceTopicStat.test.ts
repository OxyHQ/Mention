/**
 * A topic context stat's feed is fetched by its own descriptor, from the filters
 * alone: it is not a profile feed, and a stale client must never fall through to
 * an unrelated feed with a 200.
 */

const mockAuthenticatedGet = jest.fn();

jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (...args: unknown[]) => mockAuthenticatedGet(...args),
  },
  publicClient: {},
  isNotFoundError: () => false,
}));

jest.mock('@/lib/oxyServices', () => ({
  oxyServices: { http: { getAccessToken: () => 'token' } },
}));

jest.mock('@oxy.so/core/logger', () => ({
  ...jest.requireActual('@oxy.so/core/logger'),
  logger: { debug: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));

import { feedService } from '../feedService';

beforeEach(() => {
  mockAuthenticatedGet.mockReset();
  mockAuthenticatedGet.mockResolvedValue({ data: { items: [], hasMore: false, totalCount: 0 } });
});

describe('feedService topic stat feed', () => {
  it('reads the stat descriptor from the engine', async () => {
    await feedService.getFeed({
      type: 'posts',
      cursor: 'c-1',
      limit: 10,
      filters: { topicContextId: 'example-topic', topicContextStatId: 'example-stat' },
    });

    expect(mockAuthenticatedGet).toHaveBeenCalledWith(
      '/feed/mtn',
      expect.objectContaining({
        params: { descriptor: 'topicstat|example-topic|example-stat', cursor: 'c-1', limit: 10 },
      }),
    );
  });

  it('does not treat a half-specified stat as one', async () => {
    await feedService.getFeed({ type: 'posts', filters: { topicContextId: 'example-topic' } });

    expect(mockAuthenticatedGet).toHaveBeenCalledWith(
      '/feed/mtn',
      expect.objectContaining({ params: expect.objectContaining({ descriptor: 'posts' }) }),
    );
  });
});
