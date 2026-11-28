/**
 * `fetchProfileByHandle` asks Mention's backend, never Oxy: a federated profile
 * is resolved server-to-server, so the browser's only request for it goes to
 * `GET /profile/by-handle` on Mention's API.
 */

const mockAuthenticatedGet = jest.fn();

jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: (...args: unknown[]) => mockAuthenticatedGet(...args) },
}));

import { fetchProfileByHandle } from '../profileByHandleService';

describe('fetchProfileByHandle', () => {
  beforeEach(() => mockAuthenticatedGet.mockReset());

  it("reads Mention's /profile/by-handle with the handle and the query's signal", async () => {
    const profile = { id: 'fed-atrupar', username: 'atrupar.com@bsky.social' };
    mockAuthenticatedGet.mockResolvedValue({ data: { profile } });
    const signal = new AbortController().signal;

    await expect(fetchProfileByHandle('atrupar.com@bsky.social', signal)).resolves.toBe(profile);
    expect(mockAuthenticatedGet).toHaveBeenCalledWith('/profile/by-handle', {
      params: { handle: 'atrupar.com@bsky.social' },
      signal,
    });
    // A relative path on Mention's own client: never an Oxy origin or route.
    const [path] = mockAuthenticatedGet.mock.calls[0] as [string];
    expect(path).not.toMatch(/oxy\.so|profiles\/resolve/);
  });

  it('answers null for a handle with no profile', async () => {
    mockAuthenticatedGet.mockResolvedValue({ data: { profile: null } });

    await expect(fetchProfileByHandle('nobody@mastodon.social')).resolves.toBeNull();
  });

  it('lets a failure reject so it is retried, not shown as "not found"', async () => {
    mockAuthenticatedGet.mockRejectedValue(
      Object.assign(new Error('unavailable'), { status: 503 }),
    );

    await expect(fetchProfileByHandle('alice@mastodon.example')).rejects.toMatchObject({
      status: 503,
    });
  });
});
