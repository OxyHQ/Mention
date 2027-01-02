import { tipService } from '../tipService';

const mockAuthenticated = { get: jest.fn(), post: jest.fn(), patch: jest.fn() };
const mockPublic = { get: jest.fn() };
jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (...args: unknown[]) => mockAuthenticated.get(...args),
    post: (...args: unknown[]) => mockAuthenticated.post(...args),
    patch: (...args: unknown[]) => mockAuthenticated.patch(...args),
  },
  publicClient: { get: (...args: unknown[]) => mockPublic.get(...args) },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthenticated.get.mockResolvedValue({ data: { ok: 'get' } });
  mockAuthenticated.post.mockResolvedValue({ data: { ok: 'post' } });
  mockAuthenticated.patch.mockResolvedValue({ data: { ok: 'patch' } });
});

describe('tipService', () => {
  it('reads and changes the viewer’s own tip settings', async () => {
    expect(await tipService.settings()).toEqual({ ok: 'get' });
    expect(mockAuthenticated.get).toHaveBeenCalledWith('/tips/settings');
    expect(await tipService.link()).toEqual({ ok: 'post' });
    expect(mockAuthenticated.post).toHaveBeenCalledWith('/tips/settings/link');
    await tipService.sync();
    expect(mockAuthenticated.post).toHaveBeenLastCalledWith('/tips/settings/sync');
    await tipService.setEnabled(false);
    expect(mockAuthenticated.patch).toHaveBeenCalledWith('/tips/settings', { enabled: false });
  });

  it('starts a tip with exactly the request it is given, and reads one by id', async () => {
    const request = {
      creatorId: 'c1',
      amountFairBaseUnits: 500_000_000,
      idempotencyKey: 'k',
      postId: 'p1',
    };
    await tipService.start(request);
    expect(mockAuthenticated.post).toHaveBeenCalledWith('/tips', request);
    await tipService.get('a/b');
    expect(mockAuthenticated.get).toHaveBeenLastCalledWith('/tips/a%2Fb');
  });

  it('asks publicly whether a profile shows the Tip action, and only a true answer counts', async () => {
    mockPublic.get.mockResolvedValueOnce({ data: { tipsEnabled: true } });
    expect(await tipService.tipsEnabled('creator 1')).toBe(true);
    expect(mockPublic.get).toHaveBeenCalledWith('/tips/creators/creator%201', {
      signal: undefined,
    });
    mockPublic.get.mockResolvedValueOnce({ data: { tipsEnabled: 'yes' } });
    expect(await tipService.tipsEnabled('c')).toBe(false);
  });
});
