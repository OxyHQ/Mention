/**
 * `getPostOriginPeople`: one authenticated read of a page of an origin's list,
 * with no transport retry (the list offers its own, and a page may cost another
 * network a request).
 */

const mockAuthenticatedGet = jest.fn();

jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: (...args: unknown[]) => mockAuthenticatedGet(...args) },
  publicClient: {},
  isNotFoundError: () => false,
}));

jest.mock('@/lib/oxyServices', () => ({
  oxyServices: {
    http: { getAccessToken: () => 'token' },
    getClient: () => ({ getAccessToken: () => 'token' }),
    getCurrentUserId: () => 'viewer-1',
  },
}));

jest.mock('@oxy.so/core/logger', () => ({
  ...jest.requireActual('@oxy.so/core/logger'),
  logger: { debug: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));

import { feedService } from '../feedService';

const PAGE = { status: 'ok', people: [], nextCursor: '1.YWI' };

describe('feedService origin lists', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthenticatedGet.mockResolvedValue({ data: PAGE });
  });

  it.each(['likes', 'reposts'] as const)('reads the first page of %s', async (kind) => {
    await expect(feedService.getPostOriginPeople('p1', kind)).resolves.toEqual(PAGE);
    expect(mockAuthenticatedGet).toHaveBeenCalledWith(`/posts/p1/${kind}/origin`, {
      params: {},
      retry: false,
    });
  });

  it('passes the cursor of a later page back', async () => {
    await feedService.getPostOriginPeople('p1', 'likes', '1.YWI');
    expect(mockAuthenticatedGet).toHaveBeenCalledWith('/posts/p1/likes/origin', {
      params: { cursor: '1.YWI' },
      retry: false,
    });
  });
});
