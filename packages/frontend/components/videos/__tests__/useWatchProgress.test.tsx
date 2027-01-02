import { useEffect } from 'react';
import { AppState } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TestRenderer, { act } from 'react-test-renderer';
import { followSessionRuntime } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { saveWatchPosition, useWatchProgress, watchReporter } from '../useWatchProgress';
import { resumePoint, watchedShare } from '../resumePoint';

let mockUser: string | undefined;
const mockGet = jest.fn();
const mockPut = jest.fn();
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: mockUser }, canUsePrivateApi: !!mockUser }),
}));
jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (...args: unknown[]) => mockGet(...args),
    put: (...args: unknown[]) => mockPut(...args),
  },
}));

const target = { viewerId: 'me', postId: 'post', mediaIndex: 2, resume: 14 };
let position: ReturnType<typeof useWatchProgress>;
function Player({ preview }: { preview?: boolean }) {
  const current = useWatchProgress(preview ? undefined : target);
  useEffect(() => {
    position = current;
  }, [current]);
  return null;
}

let client: QueryClient;
let renderer: TestRenderer.ReactTestRenderer | undefined;
let notify: () => void;
let stop: () => void;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockUser = 'me';
  client = new QueryClient();
  mockGet.mockResolvedValue({ data: { paused: false } });
  mockPut.mockResolvedValue({ data: { recorded: true } });
  stop = followSessionRuntime({
    getSnapshot: () => ({ account: mockUser ? { id: mockUser } : null }),
    subscribe: (listener) => {
      notify = listener;
      return () => {};
    },
  });
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  client.clear();
  stop();
  jest.restoreAllMocks();
  jest.useRealTimers();
});
async function mount(preview = false) {
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>
        <Player preview={preview} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(5);
  });
}
async function unmount() {
  await act(async () => renderer?.unmount());
  renderer = undefined;
}

it.each([
  [4.99, 90, undefined, undefined],
  [5, 90, 5, 5 / 90],
  [79.9, 90, 79.9, 79.9 / 90],
  [80, 90, undefined, 1],
  [90, 90, undefined, 1],
  [11, 0, 11, undefined],
  [Number.NaN, 90, undefined, undefined],
])(
  'uses the same start and finish boundaries as the poster for %s of %s seconds',
  (seconds, length, resume, bar) => {
    expect(resumePoint(seconds, length)).toBe(resume);
    expect(watchedShare(seconds, length)).toBe(bar);
  },
);

it('starts a finished video over even when its hydrated position was earlier', async () => {
  client.setQueryData(viewerQueryKeys.watchPosition('me', 'post'), {
    position: 118,
    duration: 120,
    mediaIndex: 2,
  });
  await mount();
  expect(position.resume).toBeUndefined();
  await unmount();
  expect(mockPut).not.toHaveBeenCalled();
});

it('samples wall time only while playing and flushes distinct pause, background and final positions', () => {
  const send = jest.fn();
  const reporter = watchReporter(1, send);
  reporter.update(10, 60, false, false);
  reporter.update(11, 60, true, false);
  jest.advanceTimersByTime(9_999);
  reporter.update(31, 60, true, false);
  expect(send).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  reporter.update(32, 60, true, false);
  expect(send).toHaveBeenLastCalledWith({ mediaIndex: 1, position: 32, duration: 60 });
  reporter.update(35, 60, true, false);
  reporter.update(35, 60, false, false);
  reporter.flush();
  expect(send).toHaveBeenCalledTimes(2);
  reporter.update(0, 60, false, true);
  expect(send).toHaveBeenLastCalledWith({ mediaIndex: 1, position: 60, duration: 60 });
  reporter.flush();
  expect(send).toHaveBeenCalledTimes(3);
});

it('rejects invalid times and omits unknown stream lengths', () => {
  const send = jest.fn();
  const reporter = watchReporter(3, send);
  for (const t of [NaN, -1, 0, Infinity, 89_000]) reporter.update(t, 60, true, false);
  reporter.flush();
  expect(send).not.toHaveBeenCalled();
  reporter.update(6, Infinity, true, false);
  reporter.flush();
  expect(send).toHaveBeenCalledWith({ mediaIndex: 3, position: 6 });
});

it.each(['preview', 'guest', 'other viewer', 'paused', 'unknown privacy'])(
  'never records %s',
  async (mode) => {
    if (mode === 'guest') mockUser = undefined;
    if (mode === 'other viewer') mockUser = 'other';
    if (mode === 'paused') mockGet.mockResolvedValue({ data: { paused: true } });
    if (mode === 'unknown privacy') mockGet.mockRejectedValue(Error('offline'));
    await mount(mode === 'preview');
    expect(position.resume).toBe(mode === 'paused' || mode === 'unknown privacy' ? 14 : undefined);
    position.report(30, 88, true, false);
    await unmount();
    if (mode !== 'paused' && mode !== 'unknown privacy') expect(mockGet).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
    expect(client.getQueryData(viewerQueryKeys.watchPosition('me', 'post'))).toBeUndefined();
  },
);

it.each(['all', 'post'])('drops an unreported sample when the reader deletes %s', async (scope) => {
  await mount();
  position.report(17, 90, true, false);
  if (scope === 'post') client.setQueryData(viewerQueryKeys.watchPosition('me', 'post'), null);
  else client.setQueryData(viewerQueryKeys.watchHistoryCleared('me'), true);
  await unmount();
  expect(mockPut).not.toHaveBeenCalled();
  await mount();
  expect(position.resume).toBeUndefined();
  position.report(21, 90, true, false);
  await unmount();
  expect(mockPut).toHaveBeenCalledTimes(1);
  expect(mockPut).toHaveBeenCalledWith(
    '/watch/history/post',
    expect.objectContaining({ position: 21 }),
    expect.anything(),
  );
});

it('stops recording immediately on pause and starts with a new sample after resuming', async () => {
  await mount();
  const key = viewerQueryKeys.watchHistorySettings('me');
  position.report(19, 90, true, false);
  await act(async () => {
    client.setQueryData(key, { paused: true });
    position.report(19, 90, false, false);
    await jest.advanceTimersByTimeAsync(5);
  });
  expect(mockPut).not.toHaveBeenCalled();
  position.report(26, 90, true, false);
  await act(async () => {
    client.setQueryData(key, { paused: false });
    await jest.advanceTimersByTimeAsync(5);
  });
  position.report(32, 90, true, false);
  await unmount();
  expect(mockPut).toHaveBeenCalledTimes(1);
  expect(mockPut.mock.calls[0][1].position).toBe(32);
});

it('resumes on return without moving the active decoder and reports a final point at exit', async () => {
  const sub = jest.spyOn(AppState, 'addEventListener');
  await mount();
  expect(mockGet).toHaveBeenCalledWith(
    '/watch/history/settings',
    expect.objectContaining({ retry: false }),
  );
  expect(position.resume).toBe(14);
  position.report(25, 90, true, false);
  const background = sub.mock.calls.find(([event]) => event === 'change')?.[1];
  if (typeof background !== 'function') throw Error('Missing AppState listener');
  await act(async () => {
    background('background');
  });
  expect(mockPut).toHaveBeenCalledWith(
    '/watch/history/post',
    { position: 25, mediaIndex: 2, duration: 90 },
    expect.objectContaining({ retry: false }),
  );
  expect(position.resume).toBe(14);
  position.report(28, 90, true, false);
  await unmount();
  expect(mockPut).toHaveBeenCalledTimes(2);
  await mount();
  expect(position.resume).toBe(28);
  await unmount();
  client.setQueryData(viewerQueryKeys.watchPosition('me', 'post'), { position: 40, mediaIndex: 1 });
  await mount();
  expect(position.resume).toBeUndefined();
});

it('does not flush or finish another account’s request after a switch', async () => {
  await mount();
  position.report(21, 99, true, false);
  const promise = saveWatchPosition('me', 'a/b', { position: 11, mediaIndex: 2 });
  mockUser = 'other';
  notify();
  expect(mockPut.mock.calls[0][0]).toBe('/watch/history/a%2Fb');
  expect(mockPut.mock.calls[0][2].signal.aborted).toBe(true);
  await expect(promise).resolves.toBe(false);
  await unmount();
  await expect(saveWatchPosition('me', 'post', { position: 26 })).resolves.toBe(false);
  expect(mockPut).toHaveBeenCalledTimes(1);
});

it('keeps the player usable on rejected writes and does not retry a throttled report', async () => {
  mockPut
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce({ data: { recorded: false } });
  await expect(saveWatchPosition('me', 'post', { position: 5 })).resolves.toBe(false);
  await expect(saveWatchPosition('me', 'post', { position: 7 })).resolves.toBe(false);
  expect(mockPut).toHaveBeenCalledTimes(2);
});
