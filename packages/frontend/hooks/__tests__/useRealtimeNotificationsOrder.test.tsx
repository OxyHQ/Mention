import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useRealtimeNotifications } from '@/hooks/useRealtimeNotifications';
import { subscribeToStoryStickers } from '@/lib/storyStickerEvents';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

type Handler = (...args: unknown[]) => void;
const mockSockets: { handlers: Map<string, Handler>; disconnect: jest.Mock }[] = [];
let mockEpoch = 1;
const mockTokenListeners = new Set<() => void>();
jest.mock('socket.io-client', () => ({
  io: () => {
    const handlers = new Map<string, Handler>();
    const socket = {
      connected: false,
      connect: () => socket,
      on: (event: string, handler: Handler) => {
        handlers.set(event, handler);
        return socket;
      },
      removeAllListeners: () => handlers.clear(),
      disconnect: jest.fn(),
    };
    mockSockets.push({ handlers, disconnect: socket.disconnect });
    return socket;
  },
}));

// A validator load the test releases by hand, to hold the first event in flight.
jest.mock('@/lib/notificationValidation', () => {
  const validation = jest.requireActual('@/types/validation');
  let release: () => void = () => undefined;
  const loaded = new Promise((resolve) => {
    release = () => resolve(validation);
  });
  return { loadNotificationValidation: () => loaded, releaseForTest: () => release() };
});
const releaseValidators = () =>
  (
    jest.requireMock('@/lib/notificationValidation') as { releaseForTest: () => void }
  ).releaseForTest();

const mockAuth = {
  user: { id: 'viewer-1' } as { id: string } | null,
  isAuthenticated: true,
  isReady: true,
  oxyServices: {
    http: {
      getSessionEpoch: () => mockEpoch,
      addTokenChangeListener: (listener: () => void) => {
        mockTokenListeners.add(listener);
        return () => {
          mockTokenListeners.delete(listener);
        };
      },
    },
    createLinkedClient: () => ({ getAccessToken: async () => 't', dispose: () => {} }),
  },
};
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
jest.mock('@/config', () => ({
  API_URL: 'https://example.test',
  API_URL_SOCKET: 'wss://example.test',
}));

const notification = (id: string) => ({
  _id: id,
  recipientId: 'viewer-1',
  actorId: 'actor',
  type: 'follow',
  entityId: 'actor',
  entityType: 'user',
  read: false,
  createdAt: '2026-09-28T00:00:00.000Z',
});

function Bridge() {
  useRealtimeNotifications();
  return null;
}

function seed(client: QueryClient) {
  client.setQueryData(viewerQueryKeys.notifications('viewer-1'), {
    pages: [{ notifications: [], unreadCount: 0, hasMore: false, limit: 20 }],
    pageParams: [undefined],
  });
}

const ids = (client: QueryClient) =>
  (
    client.getQueryData(viewerQueryKeys.notifications('viewer-1')) as {
      pages: { notifications: { _id: string }[] }[];
    }
  ).pages[0].notifications.map((n) => n._id);

describe('useRealtimeNotifications', () => {
  it('applies events in arrival order while the validators are still loading', async () => {
    const client = new QueryClient();
    seed(client);
    act(() => {
      TestRenderer.create(
        <QueryClientProvider client={client}>
          <Bridge />
        </QueryClientProvider>,
      );
    });
    const { handlers } = mockSockets.at(-1)!;

    // Insert, then delete the same notification, both before the load settles:
    // the delete must not land first and leave the insert behind.
    handlers.get('notification')!(notification('n1'));
    handlers.get('notificationDeleted')!('n1');
    handlers.get('notification')!(notification('n2'));
    await act(async () => {
      releaseValidators();
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(ids(client)).toEqual(['n2']);
  });

  it('drops an event still queued when the socket is replaced', async () => {
    const client = new QueryClient();
    seed(client);
    mockAuth.user = { id: 'viewer-1' };
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={client}>
          <Bridge />
        </QueryClientProvider>,
      );
    });
    const { handlers } = mockSockets.at(-1)!;
    handlers.get('notification')!(notification('late'));

    // Signed out before the queued insert could apply.
    mockAuth.user = null;
    act(() =>
      renderer.update(
        <QueryClientProvider client={client}>
          <Bridge />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      releaseValidators();
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(ids(client)).not.toContain('late');
  });
  it('caches a terminal Boost update only for the authenticated viewer and post', async () => {
    const client = new QueryClient();
    mockAuth.user = { id: 'viewer-1' };
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={client}>
          <Bridge />
        </QueryClientProvider>,
      );
    });
    const onBoost = mockSockets.at(-1)?.handlers.get('boost:checkout');
    if (!onBoost) throw new Error('Boost event listener missing');
    const update = { postId: 'post', contributionId: 'order', status: 'paid' };
    const cacheKey = viewerQueryKeys.boostCheckout('viewer-1', 'post');
    act(() => {
      onBoost(null);
      onBoost({ ...update, postId: 123 });
      onBoost({ ...update, contributionId: null });
      onBoost({ ...update, status: 'pending' });
    });
    expect(client.getQueryData(cacheKey)).toBeUndefined();
    act(() => onBoost(update));
    expect(client.getQueryData(cacheKey)).toEqual(update);
    expect(client.getQueryData(viewerQueryKeys.boostCheckout('viewer-2', 'post'))).toBeUndefined();
    const closed = { ...update, status: 'closed' };
    act(() => onBoost(closed));
    expect(client.getQueryData(cacheKey)).toEqual(closed);
    await act(async () => renderer.unmount());
    act(() => onBoost(update));
    expect(client.getQueryData(cacheKey)).toEqual(closed);
  });

  it('replaces the old epoch immediately and ignores its queued events', async () => {
    mockAuth.user = { id: 'viewer-1' };
    const client = new QueryClient();
    seed(client);
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={client}>
          <Bridge />
        </QueryClientProvider>,
      );
    });
    const previous = mockSockets.at(-1)!;
    const listener = jest.fn();
    const stop = subscribeToStoryStickers(listener);
    const previousSticker = previous.handlers.get('story:sticker');
    if (!previousSticker) throw new Error('Missing story listener');
    previous.handlers.get('notification')!(notification('old-epoch'));
    act(() => {
      mockEpoch += 1;
      for (const listener of [...mockTokenListeners]) listener();
    });
    const current = mockSockets.at(-1)!;
    expect(current).not.toBe(previous);
    const event = { storyId: 'story', overlayId: 'question', state: { responders: 2 } };
    previousSticker(event);
    const currentSticker = current.handlers.get('story:sticker');
    if (!currentSticker) throw new Error('Story listener did not reconnect');
    currentSticker(event);
    stop();
    currentSticker(event);
    expect(listener.mock.calls).toEqual([['viewer-1', event]]);
    expect(previous.disconnect).toHaveBeenCalledTimes(1);
    expect(previous.handlers.size).toBe(0);
    await act(async () => {
      current.handlers.get('connect')!();
      current.handlers.get('notification')!(notification('current'));
      current.handlers.get('notificationUpdated')!({ ...notification('current'), read: true });
      current.handlers.get('allNotificationsRead')!();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(ids(client)).toEqual(['current']);
    expect(client.getQueryData(viewerQueryKeys.unreadNotifications('viewer-1'))).toBe(0);
    await act(async () => {
      renderer.unmount();
    });
    expect(current.disconnect).toHaveBeenCalledTimes(1);
    expect(mockTokenListeners.size).toBe(0);
  });
});
