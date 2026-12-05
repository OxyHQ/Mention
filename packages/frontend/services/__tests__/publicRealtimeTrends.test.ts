/**
 * The socket → store hop, executed rather than read.
 *
 * Everything between the wire and the rendered data is REAL here: the real
 * `PublicRealtimeService`, the real `trendsStore`, the real handler wiring. Only
 * two things are doubled — `socket.io-client`, so a broadcast can be delivered
 * without a server, and `api`, so the refetch it triggers is observable. The
 * assertions land on STORE STATE, not on a spy handed to the code under test,
 * so a handler that stops calling `fetchTrends` fails them.
 */

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { removeItem: () => Promise.resolve() },
}));

jest.mock('@/utils/api', () => ({ api: { get: jest.fn() } }));

type MockHandler = (payload?: unknown) => void;

/** A stand-in for one Socket.IO socket, recording what the service listens to. */
class MockSocket {
  readonly handlers = new Map<string, MockHandler>();
  readonly managerHandlers = new Map<string, MockHandler>();
  connected = false;
  active = false;
  disconnectCalls = 0;
  connectCalls = 0;
  /** Every value passed to the Manager's `reconnection()`, in order. */
  readonly reconnectionSettings: boolean[] = [];

  readonly io = {
    on: (event: string, handler: MockHandler) => {
      this.managerHandlers.set(event, handler);
    },
    reconnection: (value: boolean) => {
      this.reconnectionSettings.push(value);
    },
  };

  on(event: string, handler: MockHandler) {
    this.handlers.set(event, handler);
  }

  disconnect() {
    this.disconnectCalls += 1;
    this.active = false;
    this.connected = false;
    this.handlers.get('disconnect')?.();
  }

  connect() {
    this.connectCalls += 1;
    this.active = true;
  }

  /** Deliver a server broadcast to whatever the service registered. */
  emitFromServer(event: string, payload?: unknown) {
    const handler = this.handlers.get(event);
    if (!handler) throw new Error(`nothing is listening for "${event}"`);
    if (event === 'connect') this.connected = true;
    if (event === 'disconnect') this.connected = false;
    handler(payload);
  }

  /** Fire the Manager's `reconnect`, as a real re-connection would. */
  emitReconnect() {
    const handler = this.managerHandlers.get('reconnect');
    if (!handler) throw new Error('nothing is listening for manager "reconnect"');
    handler();
  }
}

const mockIoCalls: Array<{ url: string; opts: Record<string, unknown> }> = [];
const mockSockets: MockSocket[] = [];
let mockManagerAutoConnect = false;

jest.mock('socket.io-client', () => ({
  io: (url: string, opts: Record<string, unknown>) => {
    mockIoCalls.push({ url, opts });
    const socket = new MockSocket();
    if (mockManagerAutoConnect) socket.connect();
    mockSockets.push(socket);
    return socket;
  },
}));

import { api } from '@/utils/api';
import { PUBLIC_REALTIME_IDLE_MS, PublicRealtimeService } from '@/services/publicRealtimeService';
import { useTrendsStore } from '@/stores/trendsStore';
import { PUBLIC_REALTIME_EVENTS, PUBLIC_REALTIME_NAMESPACE } from '@mention/shared-types';

const mockApiGet = api.get as jest.Mock;
let publicRealtimeService: PublicRealtimeService;
let stopWatching: () => void;

/** The socket the service is currently holding. */
function liveSocket(): MockSocket {
  const socket = mockSockets.at(-1);
  if (!socket) throw new Error('the service never opened a socket');
  return socket;
}

/** One trend as `GET /trending` serves it. */
function trend(name: string, volume: number, series?: number[]) {
  return {
    _id: name,
    name,
    type: 'hashtag',
    score: 10,
    volume,
    momentum: 0.5,
    rank: 1,
    calculatedAt: '2026-07-29T06:00:00.000Z',
    ...(series ? { series } : {}),
  };
}

function respond(trending: unknown[], recId: string) {
  mockApiGet.mockResolvedValueOnce({ data: { trending, summary: '', recId } });
}

/** Let the store's `await api.get(...)` and its continuation settle. */
async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  mockIoCalls.length = 0;
  mockSockets.length = 0;
  mockManagerAutoConnect = false;
  mockApiGet.mockReset().mockResolvedValue({ data: { trending: [] } });
  useTrendsStore.getState().resetViewerState();
  useTrendsStore.getState().setReaderLanguages([]);
  publicRealtimeService = new PublicRealtimeService();
  stopWatching = publicRealtimeService.watchTrendsDemand();
});

afterEach(() => {
  stopWatching();
  useTrendsStore.getState().resetViewerState();
});

describe('public realtime transport', () => {
  it('connects to the public namespace with NO credentials', () => {
    expect(mockIoCalls).toHaveLength(0);
    useTrendsStore.getState().startPolling();

    expect(mockIoCalls).toHaveLength(1);
    expect(mockIoCalls[0].url).toBe(`ws://localhost:4110${PUBLIC_REALTIME_NAMESPACE}`);
    // The whole point of this connection: a signed-out visitor can open it.
    // Anything token-shaped here would mean it needs a session after all.
    expect(mockIoCalls[0].opts).not.toHaveProperty('auth');
    expect(mockIoCalls[0].opts).not.toHaveProperty('query');
    expect(mockIoCalls[0].opts.reconnection).toBe(true);
  });

  it('retries with the shared jittered backoff (lib/socketReconnect)', () => {
    useTrendsStore.getState().startPolling();

    const { opts } = mockIoCalls[0];
    expect(opts).toMatchObject({ reconnectionDelayMax: 30_000, randomizationFactor: 0.5 });
    expect(opts.reconnectionDelay).toBeGreaterThanOrEqual(1_000);
    expect(opts.reconnectionDelay).toBeLessThanOrEqual(5_000);
  });

  it('does not join twice when a reused manager already started the namespace', () => {
    mockManagerAutoConnect = true;
    useTrendsStore.getState().startPolling();

    expect(mockIoCalls).toHaveLength(1);
    expect(liveSocket().active).toBe(true);
    expect(liveSocket().connectCalls).toBe(1);
  });

  it('opens one socket for multiple existing leases and releases it after the last', async () => {
    jest.useFakeTimers();
    try {
      const store = useTrendsStore.getState();
      const firstLease = store.startPolling();
      const secondLease = store.startPolling();
      const socket = liveSocket();
      expect(mockIoCalls).toHaveLength(1);
      expect(socket.connectCalls).toBe(1);
      store.stopPolling(firstLease);
      await jest.advanceTimersByTimeAsync(PUBLIC_REALTIME_IDLE_MS);
      expect(socket.disconnectCalls).toBe(0);

      store.stopPolling(secondLease);
      await jest.advanceTimersByTimeAsync(PUBLIC_REALTIME_IDLE_MS - 1);
      expect(socket.disconnectCalls).toBe(0);
      await jest.advanceTimersByTimeAsync(1);
      expect(socket.disconnectCalls).toBe(1);
      expect(socket.reconnectionSettings).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('retains the connection across brief navigation and viewer changes', async () => {
    jest.useFakeTimers();
    try {
      const store = useTrendsStore.getState();
      const firstLease = store.startPolling();
      const socket = liveSocket();
      store.stopPolling(firstLease);
      await jest.advanceTimersByTimeAsync(PUBLIC_REALTIME_IDLE_MS - 1);
      const oldViewerLease = store.startPolling();
      store.resetViewerState();
      store.startPolling();
      store.stopPolling(oldViewerLease);
      await jest.advanceTimersByTimeAsync(PUBLIC_REALTIME_IDLE_MS);

      expect(mockIoCalls).toHaveLength(1);
      expect(socket.connectCalls).toBe(1);
      expect(socket.disconnectCalls).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reopens the same namespace after a long idle period', async () => {
    jest.useFakeTimers();
    try {
      const store = useTrendsStore.getState();
      const lease = store.startPolling();
      const socket = liveSocket();
      store.stopPolling(lease);
      await jest.advanceTimersByTimeAsync(PUBLIC_REALTIME_IDLE_MS);
      expect(socket.disconnectCalls).toBe(1);

      store.startPolling();
      expect(mockIoCalls).toHaveLength(1);
      expect(socket.connectCalls).toBe(2);
      expect(mockApiGet).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('opens for existing demand when the app bridge mounts and releases on teardown', () => {
    stopWatching();
    useTrendsStore.getState().startPolling();
    expect(mockIoCalls).toHaveLength(0);
    stopWatching = publicRealtimeService.watchTrendsDemand();
    const socket = liveSocket();
    stopWatching();
    expect(socket.disconnectCalls).toBe(1);
    liveSocket().emitReconnect();
    expect(mockApiGet).toHaveBeenCalledTimes(1);
  });
});

describe('trends:updated → trendsStore', () => {
  it('keeps the broadcast refresh when the earlier initial read finishes last', async () => {
    let finishInitial!: (value: unknown) => void;
    let finishBroadcast!: (value: unknown) => void;
    mockApiGet
      .mockImplementationOnce(() => new Promise((resolve) => (finishInitial = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (finishBroadcast = resolve)));

    useTrendsStore.getState().startPolling();
    liveSocket().emitFromServer(PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED, {});
    expect(mockApiGet).toHaveBeenCalledTimes(2);
    finishBroadcast({ data: { trending: [trend('tech', 55)], recId: 'batch-2' } });
    await settle();
    finishInitial({ data: { trending: [trend('tech', 40)], recId: 'batch-1' } });
    await settle();
    expect(useTrendsStore.getState().trends[0].volume).toBe(55);
    expect(useTrendsStore.getState().trends[0].recId).toBe('batch-2');
  });

  it('ignores a broadcast read from the prior viewer after reset', async () => {
    respond([trend('tech', 40)], 'initial');
    useTrendsStore.getState().startPolling();
    await settle();
    let finishOldViewer!: (value: unknown) => void;
    mockApiGet.mockImplementationOnce(() => new Promise((resolve) => (finishOldViewer = resolve)));
    liveSocket().emitFromServer(PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED, {});
    useTrendsStore.getState().resetViewerState();
    // The old viewer's lease must not keep fetching during the account switch.
    liveSocket().emitFromServer(PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED, {});
    liveSocket().emitReconnect();
    expect(mockApiGet).toHaveBeenCalledTimes(2);
    respond([trend('tech', 90)], 'current');
    useTrendsStore.getState().startPolling();
    await settle();
    finishOldViewer({ data: { trending: [trend('tech', 55)], recId: 'old-viewer' } });
    await settle();

    expect(useTrendsStore.getState().trends[0].volume).toBe(90);
    expect(useTrendsStore.getState().trends[0].recId).toBe('current');
  });

  it('opens no transport and fetches no data until a surface subscribes', async () => {
    expect(mockIoCalls).toHaveLength(0);
    expect(mockApiGet).not.toHaveBeenCalled();

    respond([trend('tech', 40)], 'batch-1');
    useTrendsStore.getState().startPolling();
    liveSocket().emitFromServer('connect');
    expect(publicRealtimeService.isConnected).toBe(true);
    await settle();
    expect(useTrendsStore.getState().trends[0].volume).toBe(40);
    expect(mockApiGet).toHaveBeenCalledTimes(1);
  });

  it('resumes with fresh data in the current language when a surface returns', async () => {
    const store = useTrendsStore.getState();
    respond([trend('tech', 40)], 'batch-1');
    const lease = store.startPolling();
    await settle();
    store.stopPolling(lease);

    store.setReaderLanguages(['es']);
    liveSocket().emitFromServer(PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED, {});
    liveSocket().emitReconnect();
    expect(mockApiGet).toHaveBeenCalledTimes(1);

    respond([trend('tech', 55)], 'batch-2');
    store.startPolling();
    await settle();
    expect(mockApiGet).toHaveBeenNthCalledWith(2, '/trending', { limit: 10, lang: 'es' });
    expect(useTrendsStore.getState().trends[0].recId).toBe('batch-2');
  });

  it('refreshes when the first requested list is still loading', async () => {
    let finishFirst: (value: unknown) => void = () => {
      throw new Error('First request was not started');
    };
    let finishSecond: (value: unknown) => void = () => {
      throw new Error('Second request was not started');
    };
    mockApiGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    );
    mockApiGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSecond = resolve;
        }),
    );
    useTrendsStore.getState().startPolling();
    liveSocket().emitFromServer(PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED, {});
    expect(mockApiGet).toHaveBeenCalledTimes(2);

    finishFirst({ data: { trending: [trend('tech', 40)], summary: '', recId: 'batch-1' } });
    await settle();
    finishSecond({ data: { trending: [trend('tech', 55)], summary: '', recId: 'batch-2' } });
    await settle();
    expect(useTrendsStore.getState().trends[0].volume).toBe(55);
  });

  it('advances the rendered series when the server publishes a new batch', async () => {
    respond([trend('tech', 40, [1, 2, 3, 4, 5, 6])], 'batch-1');
    useTrendsStore.getState().startPolling();
    await settle();
    expect(useTrendsStore.getState().trends[0].series).toEqual([1, 2, 3, 4, 5, 6]);

    // A batch lands server-side and the notice arrives on the wire.
    respond([trend('tech', 55, [2, 3, 4, 5, 6, 7])], 'batch-2');
    liveSocket().emitFromServer(PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED, {
      calculatedAt: '2026-07-29T06:30:00.000Z',
    });
    await settle();

    // The store — not a spy — holds the new batch. This is the hop.
    expect(useTrendsStore.getState().trends[0].series).toEqual([2, 3, 4, 5, 6, 7]);
    expect(useTrendsStore.getState().trends[0].volume).toBe(55);
    expect(mockApiGet).toHaveBeenNthCalledWith(2, '/trending', { limit: 10 });
  });

  it('refetches silently — a push never flashes the list back to a spinner', async () => {
    respond([trend('tech', 40)], 'batch-1');
    useTrendsStore.getState().startPolling();
    await settle();

    respond([trend('tech', 55)], 'batch-2');
    liveSocket().emitFromServer(PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED, {});

    expect(useTrendsStore.getState().isLoading).toBe(false);
  });
});

describe('reconnect resync', () => {
  it('refetches the WHOLE list after a reconnection, never appending', async () => {
    respond([trend('tech', 40, [1, 2, 3, 4, 5, 6])], 'batch-1');
    useTrendsStore.getState().startPolling();
    await settle();

    // The client slept through five batches; the server's current series shares
    // no points with the one on screen. A delta path would leave a gap here.
    respond([trend('tech', 90, [11, 12, 13, 14, 15, 16])], 'batch-7');
    liveSocket().emitReconnect();
    await settle();

    expect(useTrendsStore.getState().trends[0].series).toEqual([11, 12, 13, 14, 15, 16]);
  });

  it('issues no reconnect request during the idle grace period', () => {
    const store = useTrendsStore.getState();
    const lease = store.startPolling();
    const socket = liveSocket();
    store.stopPolling(lease);
    expect(socket.active).toBe(true);
    socket.emitReconnect();
    expect(mockApiGet).toHaveBeenCalledTimes(1);
  });
});

describe('trends safety polling', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    useTrendsStore.getState().resetViewerState();
    jest.useRealTimers();
  });

  it('checks at 15 minutes while connected and returns to five minutes after disconnect', async () => {
    respond([trend('tech', 40)], 'batch-1');
    useTrendsStore.getState().startPolling();
    liveSocket().emitFromServer('connect');
    await settle();

    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(mockApiGet).toHaveBeenCalledTimes(1);
    respond([trend('tech', 55)], 'missed-notice');
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(mockApiGet).toHaveBeenCalledTimes(2);
    expect(useTrendsStore.getState().trends[0].recId).toBe('missed-notice');

    liveSocket().emitFromServer('disconnect');
    respond([trend('tech', 60)], 'disconnected');
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(mockApiGet).toHaveBeenCalledTimes(3);
    expect(useTrendsStore.getState().trends[0].recId).toBe('disconnected');
  });

  it('recovers a failed push read within five minutes on an open socket', async () => {
    respond([trend('tech', 40)], 'batch-1');
    useTrendsStore.getState().startPolling();
    liveSocket().emitFromServer('connect');
    await settle();

    mockApiGet.mockRejectedValueOnce(new Error('unavailable'));
    liveSocket().emitFromServer(PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED, {});
    await settle();

    respond([trend('tech', 55)], 'recovered');
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(mockApiGet).toHaveBeenCalledTimes(3);
    expect(useTrendsStore.getState().trends[0].recId).toBe('recovered');
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(mockApiGet).toHaveBeenCalledTimes(3);
  });

  it('can recover from a stalled first read before the older response arrives', async () => {
    let finishInitial!: (value: unknown) => void;
    mockApiGet.mockImplementationOnce(() => new Promise((resolve) => (finishInitial = resolve)));
    useTrendsStore.getState().startPolling();

    respond([trend('tech', 55)], 'recovered');
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(mockApiGet).toHaveBeenCalledTimes(2);
    expect(useTrendsStore.getState().trends[0].recId).toBe('recovered');

    finishInitial({ data: { trending: [trend('tech', 40)], recId: 'stalled' } });
    await settle();
    expect(useTrendsStore.getState().trends[0].recId).toBe('recovered');
  });
});

/**
 * An open WebSocket makes the whole document ineligible for the browser's
 * back/forward cache, which is what turns a cross-document Back into a full app
 * reload. `lib/socketBfcache.web.ts` drives this pair from `pagehide`/`pageshow`.
 */
describe('back/forward-cache freeze and restore', () => {
  it('suppresses reconnection rather than only closing the socket', () => {
    useTrendsStore.getState().startPolling();
    const socket = liveSocket();

    publicRealtimeService.suspendForPageFreeze();

    expect(socket.disconnectCalls).toBe(1);
    // Without this the Manager reopens the transport within a second and the
    // page is refused the cache again, before the traversal even happens.
    expect(socket.reconnectionSettings).toEqual([false]);
  });

  it('reopens the same socket with its listeners after restore', () => {
    useTrendsStore.getState().startPolling();
    const socket = liveSocket();

    publicRealtimeService.suspendForPageFreeze();
    publicRealtimeService.resumeAfterPageRestore();

    // The same Socket, reopened — not a replacement. A second `io()` call here
    // would mean the frozen page lost its listeners and had to renegotiate.
    expect(mockIoCalls).toHaveLength(1);
    expect(socket.connectCalls).toBe(2);
    expect(socket.reconnectionSettings).toEqual([false, true]);
    expect(socket.handlers.has(PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED)).toBe(true);
  });

  it('refetches the whole list on restore, having slept through every batch', async () => {
    respond([trend('tech', 40, [1, 2, 3, 4, 5, 6])], 'batch-1');
    useTrendsStore.getState().startPolling();
    await settle();

    // Reopening by hand is not a Manager `reconnect`, so the handler bound to
    // that event never fires on this path — without its own resync the restored
    // page would show however stale a chart it was frozen with.
    respond([trend('tech', 90, [11, 12, 13, 14, 15, 16])], 'batch-7');
    publicRealtimeService.suspendForPageFreeze();
    publicRealtimeService.resumeAfterPageRestore();
    await settle();

    expect(useTrendsStore.getState().trends[0].series).toEqual([11, 12, 13, 14, 15, 16]);
  });

  it('does nothing on a restore it was never frozen for', () => {
    useTrendsStore.getState().startPolling();
    const socket = liveSocket();

    publicRealtimeService.resumeAfterPageRestore();

    // A `pageshow` that follows no freeze must not touch a live connection.
    expect(socket.connectCalls).toBe(1);
    expect(socket.reconnectionSettings).toEqual([]);
  });

  it('does not reopen an idle public socket on restore', () => {
    const store = useTrendsStore.getState();
    const lease = store.startPolling();
    const socket = liveSocket();
    store.stopPolling(lease);
    publicRealtimeService.suspendForPageFreeze();
    publicRealtimeService.resumeAfterPageRestore();

    expect(socket.disconnectCalls).toBe(1);
    expect(socket.connectCalls).toBe(1);
    expect(socket.reconnectionSettings).toEqual([false, true]);
    expect(mockApiGet).toHaveBeenCalledTimes(1);
  });

  it('waits for restore if demand arrives while the document is frozen', () => {
    publicRealtimeService.suspendForPageFreeze();
    useTrendsStore.getState().startPolling();
    expect(mockIoCalls).toHaveLength(0);
    publicRealtimeService.resumeAfterPageRestore();
    expect(mockIoCalls).toHaveLength(1);
    expect(liveSocket().connectCalls).toBe(1);
  });
});
