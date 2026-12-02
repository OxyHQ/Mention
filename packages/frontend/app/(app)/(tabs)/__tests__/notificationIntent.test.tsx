import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  notifyManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { NotificationIntent } from '@/types/notificationIntent';
import { signInAs, signOutForTests } from '@/test-support/accountScope';

let mockUserId: string | null = 'A';
let mockEpoch = 1;
const mockMarkAll = jest.fn();
const mockConfirm = jest.fn();
const mockMarkAsRead = jest.fn();
const mockDelete = jest.fn();
const mockGetNotifications = jest.fn();
type RowActions = {
  onMarkAsRead: (ids: string[], intent?: NotificationIntent) => void;
  onDelete: (ids: string[], intent?: NotificationIntent) => void;
  captureIntent: () => NotificationIntent | null;
  item: { hasUnread: boolean };
};
const mockRows: Record<string, RowActions> = {};
const mockToast = jest.fn();
/** Account-scope subscriptions still open: every surface must release its own. */
const mockAuthListeners = new Set<object>();
/** The rendered viewer (`useAuth`, the session) and the session's account, moved together. */
function setViewer(id: string | null) {
  mockUserId = id;
  signInAs(id);
}
// The real account scope, with its subscriptions counted.
jest.mock('@/lib/accountScope', () => {
  const actual = jest.requireActual('@/lib/accountScope');
  return {
    ...actual,
    subscribeAccount: (listener: () => void) => {
      const subscription = {};
      mockAuthListeners.add(subscription);
      const unsubscribe = actual.subscribeAccount(listener);
      return () => {
        mockAuthListeners.delete(subscription);
        unsubscribe();
      };
    },
  };
});
const mockTokenListeners = new Set<() => void>();
const mockT = (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key;
const mockAuth = {
  oxyServices: {
    users: { getMany: jest.fn() },
    http: { getSessionEpoch: () => mockEpoch },
    session: {
      onChange: (listener: () => void) => {
        mockTokenListeners.add(listener);
        return () => mockTokenListeners.delete(listener);
      },
      get userId() {
        return mockUserId;
      },
      get isAuthenticated() {
        return mockUserId !== null;
      },
    },
  },
  isAuthResolved: true,
  canUsePrivateApi: true,
  isPrivateApiPending: false,
};
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ ...mockAuth, user: { id: mockUserId } }),
  OxySignInButton: () => null,
}));
jest.mock('@/services/notificationService', () => ({
  notificationService: {
    getNotificationsForViewer: (...args: unknown[]) => mockGetNotifications(...args),
    markAsRead: (...args: unknown[]) => mockMarkAsRead(...args),
    deleteNotification: (...args: unknown[]) => mockDelete(...args),
    markAllAsRead: (...args: unknown[]) => mockMarkAll(...args),
  },
}));
jest.mock('@/components/notifications/NotificationItem', () => {
  const React = require('react');
  return {
    NotificationItem: React.memo(function MockNotificationItem(
      props: RowActions & { item: { key: string } },
    ) {
      mockRows[props.item.key] = props;
      return null;
    }),
  };
});
jest.mock('@/components/NotificationsList', () => {
  const React = require('react');
  return {
    NotificationsList: ({
      items,
      renderRow,
    }: {
      items: { key: string }[];
      renderRow: (item: { key: string }) => React.ReactNode;
    }) =>
      React.createElement(
        React.Fragment,
        null,
        items.map((item) =>
          React.createElement(React.Fragment, { key: item.key }, renderRow(item)),
        ),
      ),
  };
});
jest.mock('@oxy.so/bloom/error-boundary', () => ({
  ...jest.requireActual('@oxy.so/bloom/error-boundary'),
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/screen', () => {
  const React = require('react');
  return {
    ...jest.requireActual('@oxy.so/bloom/screen'),
    Screen: ({ children, header }: { children: React.ReactNode; header: React.ReactNode }) =>
      React.createElement(React.Fragment, null, header, children),
  };
});
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'),
  PageHeader: ({ actions }: { actions: React.ReactNode }) => actions,
}));
jest.mock('@oxy.so/bloom/button', () => {
  const React = require('react');
  return {
    ...jest.requireActual('@oxy.so/bloom/button'),
    Button: (props: Record<string, unknown>) => React.createElement('button', props),
  };
});
jest.mock('@oxy.so/bloom/tabs', () => ({
  ...jest.requireActual('@oxy.so/bloom/tabs'),
  Tabs: ({ children }: { children: React.ReactNode }) => children,
  TabsTrigger: () => null,
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  ...require('@/test-support/bloomTokenStyles'),
  useTheme: () => ({ colors: { border: '', primary: '', textSecondary: '' } }),
}));
jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: (...args: unknown[]) => mockToast(...args),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: mockT }) }));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/hooks/useUnreadCount', () => ({ useUnreadCount: () => 1 }));
jest.mock('@/hooks/useNotificationFilter', () => ({
  useNotificationFilter: () => ({ activeTab: 'all', selectTab: jest.fn() }),
}));
jest.mock('@/components/SEO', () => ({ SEO: () => null }));
jest.mock('@/components/notifications/NotificationSkeleton.bloom', () => {
  // `NotificationSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    NotificationSkeleton: () => null,
  }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, NotificationSkeleton: asView(mod.NotificationSkeleton) };
});
jest.mock('@/components/common/EmptyState.bloom', () => ({ EmptyState: () => null }));
jest.mock('@/components/Error.bloom', () => {
  // `Error`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ Error: () => null }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, Error: asView(mod.Error) };
});
jest.mock('@/utils/userEnrichment', () => ({ prewarmUsersByIds: jest.fn() }));
jest.mock('@/components/settings/settingsRoutes', () => ({ requestSettings: jest.fn() }));
jest.mock('@/utils/alerts', () => ({
  confirmDialog: (...args: unknown[]) => mockConfirm(...args),
}));
import NotificationsScreen from '../notifications';

function notification(id: string, read = false) {
  return {
    _id: id,
    recipientId: mockUserId ?? '',
    actorId: 'system',
    type: 'welcome',
    entityId: '',
    entityType: 'system',
    read,
    createdAt: '2026-11-01T12:00:00Z',
    actorId_populated: { _id: 'system', username: 'system' },
  };
}
type TestCache = {
  pages: { notifications: ReturnType<typeof notification>[]; unreadCount: number }[];
};
function seed(client: QueryClient, userId: string, rows: ReturnType<typeof notification>[]) {
  client.setQueryData(viewerQueryKeys.notifications(userId), {
    pages: [
      {
        notifications: rows,
        unreadCount: rows.filter((n) => !n.read).length,
        hasMore: false,
        limit: 20,
      },
    ],
    pageParams: [undefined],
  });
}
beforeAll(() => {
  notifyManager.setScheduler((callback) => callback());
});
afterAll(() => {
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});
const tick = async () => {
  await Promise.resolve();
};
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
let client: QueryClient;
let renderer: TestRenderer.ReactTestRenderer | undefined;
function ui() {
  return (
    <QueryClientProvider client={client}>
      <NotificationsScreen />
    </QueryClientProvider>
  );
}
beforeEach(() => {
  setViewer('A');
  mockEpoch = 1;
  mockAuthListeners.clear();
  mockTokenListeners.clear();
  mockMarkAll.mockReset();
  mockConfirm.mockReset();
  for (const key of Object.keys(mockRows)) delete mockRows[key];
  mockMarkAsRead.mockReset();
  mockDelete.mockReset();
  mockGetNotifications.mockReset();
  mockGetNotifications.mockImplementation(async () => ({
    notifications: [notification('one'), notification('two')],
    unreadCount: 2,
    hasMore: false,
    limit: 20,
  }));
  mockToast.mockReset();
  client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false }, mutations: { retry: false } },
  });
  seed(client, 'A', [notification('one'), notification('two')]);
});
afterEach(() => {
  onlineManager.setOnline(true);
  const current = renderer;
  if (current) act(() => current.unmount());
  client.clear();
  signOutForTests();
});

it('keeps a same-viewer offline mutation queued and sends it after reconnecting', async () => {
  onlineManager.setOnline(false);
  mockMarkAsRead.mockResolvedValue(undefined);
  await mount();
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  expect(mockMarkAsRead).not.toHaveBeenCalled();
  await act(async () => {
    onlineManager.setOnline(true);
    await client.resumePausedMutations();
    await tick();
  });
  expect(mockMarkAsRead).toHaveBeenCalledWith('one', 'A');
});

it('does not send a paused A mutation after a viewer transition', async () => {
  onlineManager.setOnline(false);
  mockMarkAsRead.mockResolvedValue(undefined);
  await mount();
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  await switchAwayAndReturn('switch');
  // AccountSwitchReset clears the viewer-scoped query and mutation caches.
  client.clear();
  await act(async () => {
    onlineManager.setOnline(true);
    await client.resumePausedMutations();
    await tick();
  });
  expect(mockMarkAsRead).not.toHaveBeenCalled();
});
async function mount() {
  await act(async () => {
    renderer = TestRenderer.create(ui());
    await tick();
  });
}
function markAllButton() {
  if (!renderer) throw new Error('Screen is not mounted');
  const button = renderer.root.findAll(
    (node) =>
      node.type === 'button' && node.props.accessibilityLabel === 'notification.mark_all_read',
  )[0];
  if (!button) throw new Error('Mark-all button not found');
  return button;
}
async function switchAwayAndReturn(kind: 'switch' | 'aba' | 'logout' | 'relogin') {
  mockEpoch++;
  setViewer(kind === 'logout' || kind === 'relogin' ? null : 'B');
  const current = renderer;
  if (!current) throw new Error('Screen is not mounted');
  act(() => {
    current.unmount();
  });
  renderer = undefined;
  if (kind === 'aba' || kind === 'relogin') {
    mockEpoch++;
    setViewer('A');
  } else if (kind === 'logout') return;
  if (!mockUserId) throw new Error('Expected a signed-in fixture');
  seed(client, mockUserId, [{ ...notification('new'), recipientId: mockUserId }]);
  await mount();
}
for (const kind of ['switch', 'aba', 'logout', 'relogin'] as const) {
  it(`does not submit A's pending confirmation after ${kind}`, async () => {
    let confirm!: (yes: boolean) => void;
    mockConfirm.mockReturnValue(
      new Promise<boolean>((resolve) => {
        confirm = resolve;
      }),
    );
    await mount();
    await act(async () => {
      markAllButton().props.onPress();
      await tick();
    });
    await switchAwayAndReturn(kind);
    await act(async () => {
      confirm(true);
      await tick();
      await tick();
    });
    expect(mockMarkAll).not.toHaveBeenCalled();
  });
  it(`does not show A's late read error after ${kind}`, async () => {
    const op = deferred();
    mockMarkAsRead.mockReturnValue(op.promise);
    await mount();
    await act(async () => {
      mockRows.one.onMarkAsRead(['one']);
      await tick();
    });
    await switchAwayAndReturn(kind);
    await act(async () => {
      op.reject(Error('late'));
      await tick();
      await tick();
    });
    expect(mockToast).not.toHaveBeenCalled();
  });
  it(`does not show A's late delete success after ${kind}`, async () => {
    const op = deferred();
    mockDelete.mockReturnValue(op.promise);
    await mount();
    await act(async () => {
      mockRows.one.onDelete(['one']);
      await tick();
    });
    await switchAwayAndReturn(kind);
    await act(async () => {
      op.resolve();
      await tick();
      await tick();
    });
    expect(mockToast).not.toHaveBeenCalled();
  });
}
it('aborts the owned confirmation on logout without unmounting the screen', async () => {
  mockConfirm.mockImplementation(
    ({ signal }: { signal: AbortSignal }) =>
      new Promise<boolean>((resolve) => signal.addEventListener('abort', () => resolve(false))),
  );
  await mount();
  await act(async () => {
    markAllButton().props.onPress();
    await tick();
  });
  const signal = (mockConfirm.mock.calls[0][0] as { signal: AbortSignal }).signal;
  expect(signal.aborted).toBe(false);
  await act(async () => {
    setViewer(null);
    mockEpoch++;
    for (const listener of mockTokenListeners) listener();
    await tick();
  });
  expect(signal.aborted).toBe(true);
  expect(mockMarkAll).not.toHaveBeenCalled();
  expect(mockAuthListeners.size).toBe(0);
  expect(mockTokenListeners.size).toBe(1);
});

for (const change of ['viewer', 'epoch', 'unmount'] as const) {
  it(`aborts the owned confirmation on ${change}`, async () => {
    mockConfirm.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<boolean>((resolve) => signal.addEventListener('abort', () => resolve(false))),
    );
    await mount();
    await act(async () => {
      markAllButton().props.onPress();
      await tick();
    });
    const signal = (mockConfirm.mock.calls[0][0] as { signal: AbortSignal }).signal;
    await act(async () => {
      if (change === 'viewer') {
        // The runtime's switch: the scope tells its subscribers synchronously.
        setViewer('B');
      } else if (change === 'epoch') {
        mockEpoch++;
        for (const listener of mockTokenListeners) listener();
      } else {
        renderer?.unmount();
        renderer = undefined;
      }
      await tick();
    });
    expect(signal.aborted).toBe(true);
    expect(mockMarkAll).not.toHaveBeenCalled();
    expect(mockAuthListeners.size).toBe(0);
    expect(mockTokenListeners.size).toBe(change === 'unmount' ? 0 : 1);
  });
}

it('keeps the confirmation open across a same-session token refresh', async () => {
  let resolve!: (confirmed: boolean) => void;
  mockConfirm.mockReturnValue(
    new Promise<boolean>((done) => {
      resolve = done;
    }),
  );
  mockMarkAll.mockResolvedValue({ message: 'ok' });
  await mount();
  await act(async () => {
    markAllButton().props.onPress();
    await tick();
    for (const listener of mockTokenListeners) listener();
  });
  const { signal, onClosed } = mockConfirm.mock.calls[0][0] as {
    signal: AbortSignal;
    onClosed: () => void;
  };
  expect(signal.aborted).toBe(false);
  await act(async () => {
    resolve(true);
    await tick();
    await tick();
  });
  expect(mockMarkAll).toHaveBeenCalledWith('A');
  expect(signal.aborted).toBe(false);
  expect(mockAuthListeners.size).toBe(1);
  expect(mockTokenListeners.size).toBe(2);
  onClosed();
  expect(mockAuthListeners.size).toBe(0);
  expect(mockTokenListeners.size).toBe(1);
});

it('keeps the confirmation owned after its answer until its visual exit finishes', async () => {
  let resolve!: (confirmed: boolean) => void;
  mockConfirm.mockReturnValue(
    new Promise<boolean>((done) => {
      resolve = done;
    }),
  );
  mockMarkAll.mockResolvedValue({ message: 'ok' });
  await mount();
  await act(async () => {
    markAllButton().props.onPress();
    await tick();
  });
  const { signal, onClosed } = mockConfirm.mock.calls[0][0] as {
    signal: AbortSignal;
    onClosed: () => void;
  };
  await act(async () => {
    resolve(true);
    await tick();
    await tick();
  });
  expect(mockMarkAll).toHaveBeenCalledTimes(1);
  expect(signal.aborted).toBe(false);
  await act(async () => {
    setViewer('B');
    mockEpoch++;
    for (const listener of mockTokenListeners) listener();
    await tick();
  });
  expect(signal.aborted).toBe(true);
  expect(mockMarkAll).toHaveBeenCalledTimes(1);
  onClosed();
  expect(mockAuthListeners.size).toBe(0);
});

it('does not mark all if the session changes after confirmation resolves but before continuation', async () => {
  let confirm!: (yes: boolean) => void;
  mockConfirm.mockReturnValue(
    new Promise<boolean>((resolve) => {
      confirm = resolve;
    }),
  );
  await mount();
  await act(async () => {
    markAllButton().props.onPress();
    await tick();
  });
  await act(async () => {
    confirm(true);
    mockEpoch++;
    for (const listener of mockTokenListeners) listener();
    await tick();
    await tick();
  });
  expect(mockMarkAll).not.toHaveBeenCalled();
  expect(mockAuthListeners.size).toBe(0);
  expect(mockTokenListeners.size).toBe(1);
});

it('does not mark all after the screen unmount is committed', async () => {
  let confirm!: (yes: boolean) => void;
  mockConfirm.mockReturnValue(
    new Promise<boolean>((resolve) => {
      confirm = resolve;
    }),
  );
  await mount();
  await act(async () => {
    markAllButton().props.onPress();
    await tick();
  });
  act(() => {
    confirm(true);
    renderer?.unmount();
    renderer = undefined;
  });
  await act(async () => {
    await tick();
    await tick();
  });
  expect(mockMarkAll).not.toHaveBeenCalled();
  expect(mockAuthListeners.size).toBe(0);
  expect(mockTokenListeners.size).toBe(0);
});

it('still submits and reports a successful mark-all for the same session', async () => {
  mockConfirm.mockResolvedValue(true);
  mockMarkAll.mockResolvedValue({ message: 'ok' });
  await mount();
  await act(async () => {
    markAllButton().props.onPress();
    await tick();
    await tick();
    await tick();
  });
  expect(mockMarkAll).toHaveBeenCalledTimes(1);
  expect(mockToast).toHaveBeenCalledWith('notification.mark_all_read_success', { type: 'success' });
});
it('still reports and resynchronizes an ordinary read error', async () => {
  const op = deferred();
  mockMarkAsRead.mockReturnValue(op.promise);
  mockGetNotifications.mockResolvedValue({
    notifications: [notification('one')],
    unreadCount: 1,
    hasMore: false,
    limit: 20,
  });
  await mount();
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  await act(async () => {
    op.reject(Error('network'));
    await tick();
    await tick();
  });
  expect(mockToast).toHaveBeenCalledWith('notification.mark_read_error', { type: 'error' });
  expect(mockGetNotifications).toHaveBeenCalled();
});
it('refuses a stale row action before the previous screen unmounts', async () => {
  await mount();
  mockEpoch++;
  setViewer('B');
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  expect(mockMarkAsRead).not.toHaveBeenCalled();
});

it('sends the viewer captured for the action to the notification service', async () => {
  mockMarkAsRead.mockResolvedValue(undefined);
  await mount();
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
    await tick();
  });
  expect(mockMarkAsRead).toHaveBeenCalledWith('one', 'A');
});
it('reverts a rejected viewer mismatch without refetching under the wrong bearer', async () => {
  const op = deferred();
  mockMarkAsRead.mockReturnValue(op.promise);
  client.setQueryData(viewerQueryKeys.unreadNotifications('A'), 2);
  await mount();
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  expect(mockRows.one.item.hasUnread).toBe(false);
  expect(
    client.getQueryData<TestCache>(viewerQueryKeys.notifications('A'))?.pages[0].notifications[0]
      .read,
  ).toBe(false);
  await act(async () => {
    op.reject(Object.assign(new Error('changed'), { code: 'VIEWER_CHANGED', status: 409 }));
    await tick();
    await tick();
  });
  expect(
    client.getQueryData<TestCache>(viewerQueryKeys.notifications('A'))?.pages[0].notifications[0]
      .read,
  ).toBe(false);
  expect(client.getQueryData(viewerQueryKeys.unreadNotifications('A'))).toBe(2);
  expect(mockGetNotifications).not.toHaveBeenCalled();
  expect(mockToast).not.toHaveBeenCalled();
});
it('does not overwrite later cache changes when a viewer mismatch settles', async () => {
  const op = deferred();
  mockMarkAsRead.mockReturnValue(op.promise);
  client.setQueryData(viewerQueryKeys.unreadNotifications('A'), 2);
  await mount();
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  await act(async () => {
    client.setQueryData<TestCache>(
      viewerQueryKeys.notifications('A'),
      (old) =>
        old && {
          ...old,
          pages: old.pages.map((page) => ({ ...page, unreadCount: 99 })),
        },
    );
    client.setQueryData(viewerQueryKeys.unreadNotifications('A'), 1);
    await tick();
  });
  await act(async () => {
    op.reject(Object.assign(new Error('changed'), { code: 'VIEWER_CHANGED', status: 409 }));
    await tick();
    await tick();
  });
  expect(
    client.getQueryData<TestCache>(viewerQueryKeys.notifications('A'))?.pages[0].unreadCount,
  ).toBe(99);
  expect(client.getQueryData(viewerQueryKeys.unreadNotifications('A'))).toBe(1);
});
it('reports and refreshes after an old backend returns 404', async () => {
  const op = deferred();
  mockMarkAsRead.mockReturnValue(op.promise);
  mockGetNotifications.mockResolvedValue({
    notifications: [notification('one')],
    unreadCount: 1,
    hasMore: false,
    limit: 20,
  });
  await mount();
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  await act(async () => {
    op.reject(Object.assign(new Error('not found'), { status: 404 }));
    await tick();
    await tick();
  });
  expect(mockToast).toHaveBeenCalledWith('notification.mark_read_error', { type: 'error' });
  expect(mockGetNotifications).toHaveBeenCalled();
});
for (const kind of ['switch', 'aba', 'logout', 'relogin'] as const) {
  it(`suppresses a late mark-all result after ${kind}`, async () => {
    const op = deferred();
    mockConfirm.mockResolvedValue(true);
    mockMarkAll.mockReturnValue(op.promise);
    await mount();
    await act(async () => {
      markAllButton().props.onPress();
      await tick();
      await tick();
    });
    expect(mockMarkAll).toHaveBeenCalledWith('A');
    await switchAwayAndReturn(kind);
    await act(async () => {
      op.resolve();
      await tick();
      await tick();
    });
    expect(mockToast).not.toHaveBeenCalled();
  });
}
for (const kind of ['switch', 'aba', 'logout', 'relogin'] as const) {
  it(`does not execute an old action menu after ${kind}`, async () => {
    mockDelete.mockResolvedValue(undefined);
    await mount();
    const oldRow = mockRows.one;
    const intent = oldRow.captureIntent();
    if (!intent) throw new Error('Expected an action intent');
    await switchAwayAndReturn(kind);
    await act(async () => {
      oldRow.onDelete(['one'], intent);
      await tick();
      await tick();
    });
    expect(mockDelete).not.toHaveBeenCalled();
  });
}
it('executes an action menu within its original session', async () => {
  mockDelete.mockResolvedValue(undefined);
  await mount();
  const row = mockRows.one;
  const intent = row.captureIntent();
  if (!intent) throw new Error('Expected an action intent');
  await act(async () => {
    row.onDelete(['one'], intent);
    await tick();
    await tick();
  });
  expect(mockDelete).toHaveBeenCalledWith('one', 'A');
});

it('AUDIT: concurrent independent writes preserve a rejected row', async () => {
  const rejected = deferred();
  const accepted = deferred();
  mockMarkAsRead.mockImplementation((id: string) =>
    id === 'one' ? rejected.promise : accepted.promise,
  );
  client.setQueryData(viewerQueryKeys.unreadNotifications('A'), 2);
  await mount();
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
    mockRows.two.onMarkAsRead(['two']);
    await tick();
  });
  await act(async () => {
    accepted.resolve();
    await tick();
    rejected.reject(Object.assign(new Error('changed'), { code: 'VIEWER_CHANGED', status: 409 }));
    await tick();
    await tick();
  });
  const list = client.getQueryData<TestCache>(viewerQueryKeys.notifications('A'))?.pages[0]
    .notifications;
  expect(list?.find((row) => row._id === 'one')?.read).toBe(false);
  expect(list?.find((row) => row._id === 'two')?.read).toBe(true);
  expect(client.getQueryData(viewerQueryKeys.unreadNotifications('A'))).toBe(1);
});

it('AUDIT: a partial grouped success is not reverted on viewer mismatch', async () => {
  const rejected = deferred();
  const accepted = deferred();
  mockMarkAsRead.mockImplementation((id: string) =>
    id === 'one' ? rejected.promise : accepted.promise,
  );
  client.setQueryData(viewerQueryKeys.unreadNotifications('A'), 2);
  await mount();
  await act(async () => {
    mockRows.one.onMarkAsRead(['one', 'two']);
    await tick();
  });
  await act(async () => {
    accepted.resolve();
    await tick();
    rejected.reject(Object.assign(new Error('changed'), { code: 'VIEWER_CHANGED', status: 409 }));
    await tick();
    await tick();
  });
  const list = client.getQueryData<TestCache>(viewerQueryKeys.notifications('A'))?.pages[0]
    .notifications;
  expect(list?.find((row) => row._id === 'one')?.read).toBe(false);
  expect(list?.find((row) => row._id === 'two')?.read).toBe(true);
  expect(client.getQueryData(viewerQueryKeys.unreadNotifications('A'))).toBe(1);
});

it('AUDIT: same-viewer epoch replacement restores a paused mutation that is never sent', async () => {
  onlineManager.setOnline(false);
  mockMarkAsRead.mockResolvedValue(undefined);
  client.setQueryData(viewerQueryKeys.unreadNotifications('A'), 2);
  await mount();
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  mockEpoch++;
  await act(async () => {
    onlineManager.setOnline(true);
    await client.resumePausedMutations();
    await tick();
    await tick();
  });
  expect(mockMarkAsRead).not.toHaveBeenCalled();
  const list = client.getQueryData<TestCache>(viewerQueryKeys.notifications('A'))?.pages[0]
    .notifications;
  expect(list?.find((row) => row._id === 'one')?.read).toBe(false);
  expect(client.getQueryData(viewerQueryKeys.unreadNotifications('A'))).toBe(2);
});

it('AUDIT: an older inbox read cannot overwrite a later confirmed write', async () => {
  let release!: (value: unknown) => void;
  const read = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  mockGetNotifications.mockImplementation(() => read);
  mockMarkAsRead.mockResolvedValue(undefined);
  await mount();
  let inFlight!: Promise<void>;
  await act(async () => {
    inFlight = client.refetchQueries({ queryKey: viewerQueryKeys.notifications('A'), exact: true });
    await tick();
  });
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
    await tick();
  });
  expect(
    client.getQueryData<TestCache>(viewerQueryKeys.notifications('A'))?.pages[0].notifications[0]
      .read,
  ).toBe(true);
  await act(async () => {
    release({
      notifications: [notification('one'), notification('two')],
      unreadCount: 2,
      hasMore: false,
      limit: 20,
    });
    await inFlight;
  });
  expect(
    client.getQueryData<TestCache>(viewerQueryKeys.notifications('A'))?.pages[0].notifications[0]
      .read,
  ).toBe(true);
});

it('AUDIT: cancelling an older read preserves a realtime update received during it', async () => {
  let release!: (value: unknown) => void;
  const read = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  mockGetNotifications.mockImplementation(() => read);
  mockMarkAsRead.mockResolvedValue(undefined);
  await mount();
  let inFlight!: Promise<void>;
  await act(async () => {
    inFlight = client.refetchQueries({ queryKey: viewerQueryKeys.notifications('A'), exact: true });
    await tick();
  });
  await act(async () => {
    client.setQueryData<TestCache>(
      viewerQueryKeys.notifications('A'),
      (old) =>
        old && {
          ...old,
          pages: old.pages.map((entry) => ({
            ...entry,
            notifications: [notification('new'), ...entry.notifications],
          })),
        },
    );
    await tick();
    mockRows.one.onMarkAsRead(['one']);
    await tick();
    await tick();
  });
  await act(async () => {
    release({
      notifications: [notification('one'), notification('two')],
      unreadCount: 2,
      hasMore: false,
      limit: 20,
    });
    await inFlight;
  });
  const ids = client
    .getQueryData<TestCache>(viewerQueryKeys.notifications('A'))
    ?.pages[0].notifications.map((item) => item._id);
  expect(ids).toEqual(['new', 'one', 'two']);
});

it('AUDIT: a refetch started during cancellation cannot overwrite a confirmed write', async () => {
  let releaseOld!: (value: unknown) => void;
  let releaseNext!: (value: unknown) => void;
  const old = new Promise<unknown>((resolve) => {
    releaseOld = resolve;
  });
  const next = new Promise<unknown>((resolve) => {
    releaseNext = resolve;
  });
  mockGetNotifications.mockReturnValueOnce(old).mockReturnValueOnce(next);
  mockMarkAsRead.mockResolvedValue(undefined);
  await mount();
  let secondStarted = false;
  const stop = client.getQueryCache().subscribe((event) => {
    if (
      !secondStarted &&
      event.type === 'updated' &&
      event.action.type === 'error' &&
      event.query.queryKey.join('|') === viewerQueryKeys.notifications('A').join('|')
    ) {
      secondStarted = true;
      void client.refetchQueries({ queryKey: viewerQueryKeys.notifications('A'), exact: true });
    }
  });
  try {
    await act(async () => {
      void client.refetchQueries({ queryKey: viewerQueryKeys.notifications('A'), exact: true });
      await tick();
      mockRows.one.onMarkAsRead(['one']);
      await tick();
      await tick();
      await tick();
    });
    expect(secondStarted).toBe(true);
    await act(async () => {
      releaseOld({
        notifications: [notification('one'), notification('two')],
        unreadCount: 2,
        hasMore: false,
        limit: 20,
      });
      releaseNext({
        notifications: [notification('one'), notification('two')],
        unreadCount: 2,
        hasMore: false,
        limit: 20,
      });
      await tick();
      await tick();
    });
    expect(
      client.getQueryData<TestCache>(viewerQueryKeys.notifications('A'))?.pages[0].notifications[0]
        .read,
    ).toBe(true);
  } finally {
    stop();
  }
});

it.each([
  ['read', ['one', 'two']],
  ['read', ['two', 'one']],
  ['delete', ['one', 'two']],
  ['delete', ['two', 'one']],
] as const)(
  'reconciles a grouped %s when a mismatch and ambiguous failure occur in either order (%s)',
  async (kind, ids) => {
    const changed = Object.assign(new Error('changed'), { code: 'VIEWER_CHANGED', status: 409 });
    const ambiguous = new Error('connection lost after dispatch');
    const operation = kind === 'read' ? mockMarkAsRead : mockDelete;
    operation.mockImplementation((id: string) =>
      Promise.reject(id === 'one' ? changed : ambiguous),
    );
    client.setQueryData(viewerQueryKeys.unreadNotifications('A'), 2);
    await mount();
    await act(async () => {
      if (kind === 'read') mockRows.one.onMarkAsRead([...ids]);
      else mockRows.one.onDelete([...ids]);
      for (let i = 0; i < 12; i++) await tick();
    });
    expect(mockGetNotifications).toHaveBeenCalledWith('A', undefined, 20);
    expect(mockToast).toHaveBeenCalledWith(
      kind === 'read' ? 'notification.mark_read_error' : 'Failed to delete notification',
      { type: 'error' },
    );
  },
);

it('an old rendered row cannot recapture a new epoch after ABA without a render', async () => {
  await mount();
  const oldRow = mockRows.one;
  const initial = oldRow.captureIntent();
  expect(initial).toEqual({ viewerId: 'A', epoch: 1 });
  setViewer('B');
  mockEpoch++;
  setViewer('A');
  mockEpoch++;
  expect(oldRow.captureIntent()).toBeNull();
  await act(async () => {
    for (const listener of mockTokenListeners) listener();
    await tick();
  });
  expect(mockRows.one.captureIntent()).toEqual({ viewerId: 'A', epoch: 3 });
  expect(oldRow.captureIntent()).toBeNull();
});
