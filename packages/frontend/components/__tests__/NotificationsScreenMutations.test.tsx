import type React from 'react';
import type { NotificationListItem } from '@/utils/groupNotifications';
import type { NotificationsInfiniteData } from '@/utils/notificationCache';
import type { TRawNotification } from '@/types/validation';
import TestRenderer, { act } from 'react-test-renderer';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { signInAs, signOutForTests } from '@/test-support/accountScope';

let mockUserId = 'A';
/**
 * The rendered viewer (`useAuth`) and the signed-in account (the scope), moved
 * together. The scope drops a scratch client, not the rendered one: these pin
 * the screen's own fencing, with every viewer's seeded page still in the cache.
 *
 * An account change hands React Query back its default (timer) scheduler
 * (`dropAccountQueries`), so the synchronous one this file runs on is put back.
 */
function setViewer(id: string) {
  mockUserId = id;
  signInAs(id);
  notifyManager.setScheduler((callback) => callback());
}
const mockMarkAsRead = jest.fn();
const mockDelete = jest.fn();
const mockGetNotifications = jest.fn();
const mockRows: Record<
  string,
  {
    item: { hasUnread: boolean };
    onMarkAsRead: (ids: string[]) => void;
    onDelete: (ids: string[]) => void;
  }
> = {};
const mockRenders: string[] = [];
let mockVisibleKeys: string[] = [];
const mockToast = jest.fn();
const mockT = (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key;
const mockAuth = {
  oxyServices: {
    users: { getMany: jest.fn() },
    http: { getSessionEpoch: () => 1 },
    session: { isAuthenticated: true, onChange: () => () => undefined },
  },
  isAuthResolved: true,
  canUsePrivateApi: true,
  isPrivateApiPending: false,
};
jest.mock('@oxy.so/core/logger', () => ({ createLogger: () => ({ error: jest.fn() }) }));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ ...mockAuth, user: { id: mockUserId } }),
  OxySignInButton: () => null,
}));
jest.mock('@/services/notificationService', () => ({
  notificationService: {
    getNotificationsForViewer: (...args: unknown[]) => mockGetNotifications(...args),
    markAsRead: (...args: unknown[]) => mockMarkAsRead(...args),
    deleteNotification: (...args: unknown[]) => mockDelete(...args),
    markAllAsRead: jest.fn(),
  },
}));
jest.mock('@/components/notifications/NotificationItem', () => {
  const React = require('react');
  return {
    NotificationItem: React.memo(function MockNotificationItem(props: {
      item: { key: string; hasUnread: boolean };
      onMarkAsRead: (ids: string[]) => void;
      onDelete: (ids: string[]) => void;
    }) {
      mockRows[props.item.key] = props;
      mockRenders.push(props.item.key);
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
      items: NotificationListItem[];
      renderRow: (item: NotificationListItem) => React.ReactElement;
    }) => {
      mockVisibleKeys = items.map((item) => item.key);
      return React.createElement(
        React.Fragment,
        null,
        items.map((item) =>
          React.createElement(React.Fragment, { key: item.key }, renderRow(item)),
        ),
      );
    },
  };
});
jest.mock('@oxy.so/bloom/error-boundary', () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/tabs', () => ({
  Tabs: ({ children }: { children: React.ReactNode }) => children,
  TabsTrigger: () => null,
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...require('@/test-support/bloomTokenStyles'),
  useTheme: () => ({ colors: { border: '', primary: '', textSecondary: '' } }),
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: mockT }) }));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/hooks/useUnreadCount', () => ({ useUnreadCount: () => 0 }));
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
import NotificationsScreen from '@/app/(app)/(tabs)/notifications';
import { prependNotification } from '@/utils/notificationCache';

function notification(id: string, read = false) {
  return {
    _id: id,
    recipientId: mockUserId,
    actorId: 'system',
    type: 'welcome',
    entityId: '',
    entityType: 'system',
    read,
    createdAt: '2026-11-01T12:00:00Z',
    actorId_populated: { _id: 'system', username: 'system' },
  };
}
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
function mounted() {
  if (!renderer) throw new Error('Screen is not mounted');
  return renderer;
}
function notificationsFor(userId: string): NotificationsInfiniteData {
  const data = client.getQueryData<NotificationsInfiniteData>(
    viewerQueryKeys.notifications(userId),
  );
  if (!data) throw new Error('Missing notification data');
  return data;
}
function whenCurrentMutationSettles(): Promise<void> {
  const cache = client.getMutationCache();
  const mutation = cache.getAll().at(-1);
  if (mutation?.state.status !== 'pending') {
    throw new Error('Expected a pending mutation');
  }
  return new Promise((resolve) => {
    const unsubscribe = cache.subscribe(() => {
      if (mutation.state.status !== 'pending') {
        unsubscribe();
        resolve();
      }
    });
  });
}
function ui() {
  return (
    <QueryClientProvider client={client}>
      <NotificationsScreen />
    </QueryClientProvider>
  );
}
beforeEach(() => {
  setViewer('A');
  mockRenders.length = 0;
  mockVisibleKeys = [];
  for (const key of Object.keys(mockRows)) delete mockRows[key];
  mockMarkAsRead.mockReset();
  mockDelete.mockReset();
  mockGetNotifications.mockReset();
  mockToast.mockReset();
  client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false }, mutations: { retry: false } },
  });
  seed(client, 'A', [notification('one'), notification('two')]);
});
afterEach(() => {
  if (renderer) act(() => renderer?.unmount());
  client.clear();
  signOutForTests();
});
it('renders each row at most once when a read becomes optimistic', async () => {
  const op = deferred();
  mockMarkAsRead.mockReturnValue(op.promise);
  await act(async () => {
    renderer = TestRenderer.create(ui());
    await tick();
  });
  mockRenders.length = 0;
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  expect(mockRows.one.item.hasUnread).toBe(false);
  expect(mockRenders.filter((key) => key === 'one')).toHaveLength(1);
  expect(mockRenders.filter((key) => key === 'two')).toHaveLength(1);
});

it('does not rerender unchanged rows when read mutation settles', async () => {
  const op = deferred();
  mockMarkAsRead.mockReturnValue(op.promise);
  await act(async () => {
    renderer = TestRenderer.create(ui());
    await tick();
  });
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  mockRenders.length = 0;
  const settled = whenCurrentMutationSettles();
  await act(async () => {
    op.resolve();
    await settled;
  });
  expect(mockRenders).toEqual([]);
  expect(mockMarkAsRead).toHaveBeenCalledWith('one', 'A');
});

it('keeps callbacks current when the viewer changes A → B → A', async () => {
  const op = deferred();
  mockMarkAsRead.mockReturnValueOnce(op.promise).mockResolvedValue(undefined);
  seed(client, 'B', [{ ...notification('b'), recipientId: 'B' }]);
  await act(async () => {
    renderer = TestRenderer.create(ui());
    await tick();
  });
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  const oldSettled = whenCurrentMutationSettles();
  setViewer('B');
  await act(async () => {
    mounted().update(ui());
    await tick();
  });
  await act(async () => {
    mockRows.b.onMarkAsRead(['b']);
    await tick();
  });
  expect(notificationsFor('B').pages[0].notifications[0].read).toBe(true);
  setViewer('A');
  await act(async () => {
    mounted().update(ui());
    await tick();
  });
  await act(async () => {
    op.resolve();
    await oldSettled;
  });
  expect(notificationsFor('B').pages[0].notifications[0].read).toBe(true);
  expect(mockMarkAsRead.mock.calls).toEqual([
    ['one', 'A'],
    ['b', 'B'],
  ]);
});
it('resynchronizes the list and reports a failed read', async () => {
  const op = deferred();
  mockMarkAsRead.mockReturnValue(op.promise);
  mockGetNotifications.mockResolvedValue({
    notifications: [notification('one'), notification('two')],
    unreadCount: 2,
    hasMore: false,
    limit: 20,
  });
  await act(async () => {
    renderer = TestRenderer.create(ui());
    await tick();
  });
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  expect(mockRows.one.item.hasUnread).toBe(false);
  expect(notificationsFor('A').pages[0].notifications[0].read).toBe(false);
  const settled = whenCurrentMutationSettles();
  await act(async () => {
    op.reject(Error('network'));
    await settled;
  });
  expect(notificationsFor('A').pages[0].notifications[0].read).toBe(false);
  expect(mockToast).toHaveBeenCalled();
  expect(mockGetNotifications).toHaveBeenCalled();
});
it('still renders incoming realtime cache updates after a successful deletion', async () => {
  const op = deferred();
  mockDelete.mockReturnValue(op.promise);
  await act(async () => {
    renderer = TestRenderer.create(ui());
    await tick();
  });
  await act(async () => {
    mockRows.one.onDelete(['one']);
    await tick();
  });
  const settled = whenCurrentMutationSettles();
  await act(async () => {
    op.resolve();
    await settled;
  });
  expect(mockDelete).toHaveBeenCalledWith('one', 'A');
  expect(mockToast).toHaveBeenCalled();
  await act(async () => {
    client.setQueryData<NotificationsInfiniteData>(viewerQueryKeys.notifications('A'), (data) =>
      data ? prependNotification(data, notification('new') as unknown as TRawNotification) : data,
    );
    await tick();
  });
  expect(mockRows.new).toBeDefined();
  expect(notificationsFor('A').pages[0].notifications.map((n) => n._id)).toEqual(['new', 'two']);
});
it('settles a pending mutation after unmount without altering another viewer', async () => {
  const op = deferred();
  mockMarkAsRead.mockReturnValue(op.promise);
  seed(client, 'B', [{ ...notification('b'), recipientId: 'B' }]);
  await act(async () => {
    renderer = TestRenderer.create(ui());
    await tick();
  });
  await act(async () => {
    mockRows.one.onMarkAsRead(['one']);
    await tick();
  });
  act(() => renderer?.unmount());
  renderer = undefined;
  const settled = whenCurrentMutationSettles();
  await act(async () => {
    op.resolve();
    await settled;
  });
  expect(notificationsFor('B').pages[0].notifications[0].read).toBe(false);
});

it('does not rerender unchanged rows when deletion settles', async () => {
  const op = deferred();
  mockDelete.mockReturnValue(op.promise);
  await act(async () => {
    renderer = TestRenderer.create(ui());
    await tick();
  });
  await act(async () => {
    mockRows.one.onDelete(['one']);
    await tick();
  });
  mockRenders.length = 0;
  const settled = whenCurrentMutationSettles();
  await act(async () => {
    op.resolve();
    await settled;
  });
  expect(mockRenders).toEqual([]);
  expect(notificationsFor('A').pages[0].notifications.map((n) => n._id)).toEqual(['two']);
});

it('resynchronizes the list after a failed deletion', async () => {
  const op = deferred();
  mockDelete.mockReturnValue(op.promise);
  mockGetNotifications.mockResolvedValue({
    notifications: [notification('one'), notification('two')],
    unreadCount: 2,
    hasMore: false,
    limit: 20,
  });
  await act(async () => {
    renderer = TestRenderer.create(ui());
    await tick();
  });
  await act(async () => {
    mockRows.one.onDelete(['one']);
    await tick();
  });
  expect(mockVisibleKeys).not.toContain('one');
  expect(notificationsFor('A').pages[0].notifications.map((n) => n._id)).toEqual(['one', 'two']);
  const settled = whenCurrentMutationSettles();
  await act(async () => {
    op.reject(Error('network'));
    await settled;
  });
  expect(notificationsFor('A').pages[0].notifications.map((n) => n._id)).toEqual(['one', 'two']);
  expect(mockToast).toHaveBeenCalled();
  expect(mockGetNotifications).toHaveBeenCalled();
});
