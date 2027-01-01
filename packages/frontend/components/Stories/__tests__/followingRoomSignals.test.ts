import type { OxyServices } from '@oxy.so/core';
import { focusManager } from '@tanstack/react-query';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { watchFollowingRooms } from '../followingRoomSignals';

jest.mock('@/config', () => ({
  SYRA_API_URL: 'https://audio.test/api',
  SYRA_SOCKET_URL: 'wss://audio.test',
}));
const mockIo = jest.fn();
jest.mock('socket.io-client', () => ({ io: (...args: unknown[]) => mockIo(...args) }));

const events = new Map<string, () => void>();
const connect = jest.fn();
const disconnect = jest.fn();
const refresh = jest.fn();
const renew = jest.fn();
const dispose = jest.fn();
const getAccessToken = jest.fn();
const createLinkedClient = jest.fn(() => ({ getAccessToken, dispose }));
const unsubscribe = jest.fn();
let notifyTokenChange: () => void;
let epoch = 0;
const oxy = {
  createLinkedClient,
  http: {
    getSessionEpoch: () => epoch,
    addTokenChangeListener: (fn: () => void) => {
      notifyTokenChange = fn;
      return unsubscribe;
    },
  },
} as unknown as OxyServices;

const signal = () => events.get('rooms:live:updated')?.();
let stop: (() => void) | undefined;
beforeEach(() => {
  jest.useFakeTimers();
  focusManager.setFocused(true);
  signInAs('viewer');
  mockIo.mockReturnValue({
    connect,
    disconnect,
    on: (event: string, fn: () => void) => events.set(event, fn),
    off: (event: string, fn: () => void) => {
      if (events.get(event) === fn) events.delete(event);
    },
  });
});
afterEach(() => {
  stop?.();
  stop = undefined;
  events.clear();
  signOutForTests();
  focusManager.setFocused(undefined);
  jest.clearAllMocks();
  jest.useRealTimers();
});

it('listens on the Syra main namespace using the linked account session, never an audio room', async () => {
  stop = watchFollowingRooms('viewer', oxy, refresh, renew);
  expect(createLinkedClient).toHaveBeenCalledWith({ baseURL: 'https://audio.test/api' });
  expect(mockIo).toHaveBeenCalledWith(
    'wss://audio.test',
    expect.objectContaining({ autoConnect: false, auth: expect.any(Function) }),
  );
  expect(connect).toHaveBeenCalledTimes(1);
  const authorize = jest.fn();
  getAccessToken.mockResolvedValueOnce('fixture');
  mockIo.mock.calls[0][1].auth(authorize);
  await Promise.resolve();
  expect(getAccessToken).toHaveBeenCalledWith('wss://audio.test', {
    signal: expect.any(AbortSignal),
  });
  expect(authorize).toHaveBeenCalledWith({ token: 'fixture' });
  events.get('connect')?.();
  jest.advanceTimersByTime(5000);
  expect(refresh).not.toHaveBeenCalled();
  signal();
  jest.advanceTimersByTime(4900);
  signal();
  expect(refresh).not.toHaveBeenCalled();
  jest.advanceTimersByTime(100);
  expect(refresh).toHaveBeenCalledTimes(1);
  events.get('connect')?.();
  jest.advanceTimersByTime(5000);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('does not claim a connection for the previous reader', () => {
  stop = watchFollowingRooms('other', oxy, refresh, renew);
  expect(mockIo).not.toHaveBeenCalled();
  expect(createLinkedClient).not.toHaveBeenCalled();
});

it('cancels pending reads in the background and leaves foreground refresh to React Query', () => {
  stop = watchFollowingRooms('viewer', oxy, refresh, renew);
  events.get('connect')?.();
  signal();
  focusManager.setFocused(false);
  expect(disconnect).toHaveBeenCalledTimes(1);
  focusManager.setFocused(true);
  events.get('connect')?.();
  expect(connect).toHaveBeenCalledTimes(2);
  jest.advanceTimersByTime(5000);
  expect(refresh).not.toHaveBeenCalled();
  signal();
  jest.advanceTimersByTime(5000);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('releases the web socket for back/forward navigation and reconnects just once on restore', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const listeners = new Map<string, (event: Partial<PageTransitionEvent>) => void>();
  const page = {
    addEventListener: (key: string, fn: (event: Partial<PageTransitionEvent>) => void) =>
      listeners.set(key, fn),
    removeEventListener: (key: string) => listeners.delete(key),
  };
  Object.defineProperty(globalThis, 'window', { value: page, configurable: true });
  try {
    stop = watchFollowingRooms('viewer', oxy, refresh, renew);
    listeners.get('pageshow')?.({ type: 'pageshow', persisted: false });
    expect(connect).toHaveBeenCalledTimes(1);
    signal();
    listeners.get('pagehide')?.({ type: 'pagehide', persisted: true });
    expect(disconnect).toHaveBeenCalledTimes(1);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    jest.advanceTimersByTime(5000);
    expect(refresh).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledTimes(1);
    listeners.get('pageshow')?.({ type: 'pageshow', persisted: true });
    expect(connect).toHaveBeenCalledTimes(2);
    stop?.();
    expect(listeners.size).toBe(0);
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

it.each(['account', 'unmount', 'session'])(
  'drops pending events and releases its session once on %s change',
  (reason) => {
    stop = watchFollowingRooms('viewer', oxy, refresh, renew);
    const delayed = events.get('rooms:live:updated');
    if (!delayed) throw new Error('No listener for the live room listing');
    signal();
    if (reason === 'account') signInAs('other');
    else if (reason === 'unmount') stop?.();
    else {
      epoch++;
      notifyTokenChange();
    }
    expect(events.size).toBe(0);
    delayed();
    stop?.();
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    jest.advanceTimersByTime(5000);
    expect(renew).toHaveBeenCalledTimes(reason === 'session' ? 1 : 0);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  },
);
