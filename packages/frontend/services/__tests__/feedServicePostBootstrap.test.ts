import type { HydratedPost } from '@mention/shared-types';

const mockAuthenticatedGet = jest.fn();
const mockPublicGet = jest.fn();
const mockGetAccessToken = jest.fn();
const mockTakeBootstrapPost = jest.fn();

jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: (...args: unknown[]) => mockAuthenticatedGet(...args) },
  publicClient: { get: (...args: unknown[]) => mockPublicGet(...args) },
  isNotFoundError: () => false,
}));

jest.mock('@/lib/oxyServices', () => ({
  oxyServices: { http: { getAccessToken: () => mockGetAccessToken() } },
}));

jest.mock('@/lib/documentBootstrap', () => ({
  takeBootstrapPost: (id: string) => mockTakeBootstrapPost(id),
}));

jest.mock('@oxy.so/core/logger', () => ({
  ...jest.requireActual('@oxy.so/core/logger'),
  logger: { debug: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));

// Jest must install the transport/auth mocks before this singleton is loaded.
import { feedService } from '../feedService';

const served = { id: 'post-1', user: { id: 'author-1' } } as unknown as HydratedPost;
const fetched = {
  id: 'post-1',
  user: { id: 'author-1' },
  fetched: true,
} as unknown as HydratedPost;

describe("feedService.getPostById and the post page's document", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPublicGet.mockResolvedValue({ data: fetched });
    mockAuthenticatedGet.mockResolvedValue({ data: fetched });
  });

  it('answers an anonymous reader from the document, without asking the server', async () => {
    mockGetAccessToken.mockReturnValue(undefined);
    mockTakeBootstrapPost.mockReturnValueOnce(served);

    await expect(feedService.getPostById('post-1')).resolves.toBe(served);
    expect(mockTakeBootstrapPost).toHaveBeenCalledWith('post-1');
    expect(mockPublicGet).not.toHaveBeenCalled();
    expect(mockAuthenticatedGet).not.toHaveBeenCalled();
  });

  it('asks the server once the document has nothing (more) for this post', async () => {
    mockGetAccessToken.mockReturnValue(undefined);
    mockTakeBootstrapPost.mockReturnValue(null);

    await expect(feedService.getPostById('post-1')).resolves.toBe(fetched);
    expect(mockPublicGet).toHaveBeenCalledWith('/feed/item/post-1', expect.anything());
  });

  it('leaves a signed-in read unchanged: never the document', async () => {
    mockGetAccessToken.mockReturnValue('session-token');
    mockTakeBootstrapPost.mockReturnValue(served);

    await expect(feedService.getPostById('post-1')).resolves.toBe(fetched);
    expect(mockTakeBootstrapPost).not.toHaveBeenCalled();
    expect(mockAuthenticatedGet).toHaveBeenCalledWith('/feed/item/post-1', expect.anything());
  });
});
