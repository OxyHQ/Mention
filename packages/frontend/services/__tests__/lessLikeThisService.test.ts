import { lessLikeThisService } from '../lessLikeThisService';
import { followSessionRuntime } from '@/lib/accountScope';

/**
 * "Show less like this" as the app sends it: to the post's own route, on the
 * account that asked, and answered `false` rather than thrown when it is not kept.
 */

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockDelete = jest.fn();

jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() }),
}));

let account = 'viewer-1';
const listeners = new Set<() => void>();
const switchTo = (id: string) => {
  account = id;
  for (const listener of listeners) listener();
};

let stopFollowing: () => void;

beforeEach(() => {
  jest.clearAllMocks();
  account = 'viewer-1';
  stopFollowing = followSessionRuntime({
    getSnapshot: () => ({ account: { id: account } }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
});
afterEach(() => stopFollowing());

it('reads whether it is offered', async () => {
  mockGet.mockResolvedValueOnce({ data: { enabled: true } });
  await expect(lessLikeThisService.availability()).resolves.toBe(true);
  expect(mockGet).toHaveBeenCalledWith('/posts/less-like-this/availability');
  mockGet.mockResolvedValueOnce({ data: {} });
  await expect(lessLikeThisService.availability()).resolves.toBe(false);
});

it('lists what can be taken back, and rejects a failed read', async () => {
  mockGet.mockResolvedValueOnce({ data: { items: [], nextCursor: 'c1' } });
  await expect(lessLikeThisService.list()).resolves.toEqual({ items: [], nextCursor: 'c1' });
  mockGet.mockResolvedValueOnce({ data: { items: [] } });
  await lessLikeThisService.list('c1');
  expect(mockGet.mock.calls).toEqual([
    ['/posts/less-like-this/mine', { params: {} }],
    ['/posts/less-like-this/mine', { params: { cursor: 'c1' } }],
  ]);
  mockGet.mockRejectedValueOnce(new Error('offline'));
  await expect(lessLikeThisService.list()).rejects.toThrow('offline');
});

it('says it and takes it back on the post’s own route', async () => {
  mockPost.mockResolvedValue({ data: { recorded: true } });
  mockDelete.mockResolvedValue({ data: { recorded: false } });

  await expect(lessLikeThisService.say('p1', 'viewer-1')).resolves.toBe(true);
  await expect(lessLikeThisService.takeBack('p1', 'viewer-1')).resolves.toBe(true);

  expect(mockPost.mock.calls[0][0]).toBe('/posts/p1/less-like-this');
  expect(mockDelete.mock.calls[0][0]).toBe('/posts/p1/less-like-this');
});

it('answers false when the server refuses', async () => {
  mockPost.mockRejectedValueOnce(new Error('404'));
  await expect(lessLikeThisService.say('p1', 'viewer-1')).resolves.toBe(false);
});

it('never writes for an account that is no longer signed in', async () => {
  await expect(lessLikeThisService.say('p1', 'viewer-2')).resolves.toBe(false);
  await expect(lessLikeThisService.say('p1', undefined)).resolves.toBe(false);
  expect(mockPost).not.toHaveBeenCalled();
});

it('aborts a write the account switched away from', async () => {
  let signal: AbortSignal | undefined;
  mockPost.mockImplementationOnce(async (_url, _body, options: { signal: AbortSignal }) => {
    signal = options.signal;
    switchTo('viewer-2');
    return { data: { recorded: true } };
  });

  await expect(lessLikeThisService.say('p1', 'viewer-1')).resolves.toBe(false);
  expect(signal?.aborted).toBe(true);
});
