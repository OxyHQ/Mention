import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockGet = jest.fn();
let mockAuth = {
  isAuthResolved: false,
  isPrivateApiPending: true,
  canUsePrivateApi: false,
  user: null as { id: string } | null,
};

// The app's `useAuth` is a store subscription, so a memoized view (a migrated `.bloom` view is
// React's `memo`) re-renders when the session changes. The mock subscribes the same way.
const mockAuthListeners = new Set<() => void>();
function mockAuthSubscribe(listener: () => void) {
  mockAuthListeners.add(listener);
  return () => {
    mockAuthListeners.delete(listener);
  };
}
function mockAuthChanged() {
  for (const listener of mockAuthListeners) listener();
}

jest.mock('@oxy.so/services/ui/client', () => {
  return {
    useAuth: () =>
      jest
        .requireActual<typeof import('react')>('react')
        .useSyncExternalStore(mockAuthSubscribe, () => mockAuth),
    OxySignInButton: () => null,
  };
});
jest.mock('@/components/SupervisedFeatureGate.bloom', () => {
  // `SupervisedFeatureGate`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    SupervisedFeatureGate: ({ children }: { children: React.ReactNode }) => children,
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
  return { ...mod, SupervisedFeatureGate: asView(mod.SupervisedFeatureGate) };
});
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `FormSkeleton`, `DetailSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    DetailSkeleton: () => null,
    FormSkeleton: () => null,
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
  return {
    ...mod,
    FormSkeleton: asView(mod.FormSkeleton),
    DetailSkeleton: asView(mod.DetailSkeleton),
  };
});
jest.mock('@/utils/shareLink', () => ({ shareLink: jest.fn() }));
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'),
  PageHeader: () => null,
}));
jest.mock('@oxy.so/bloom/button', () => ({
  ...jest.requireActual('@oxy.so/bloom/button'),
  Button: () => null,
}));
jest.mock('@oxy.so/bloom/avatar', () => ({
  ...jest.requireActual('@oxy.so/bloom/avatar'),
  Avatar: () => null,
}));
jest.mock('@oxy.so/bloom/tabs', () => ({
  ...jest.requireActual('@oxy.so/bloom/tabs'),
  Tabs: () => null,
  TabsTrigger: () => null,
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: {} }),
}));
jest.mock('@/components/ProfileCard', () => ({
  ProfileCard: () => null,
  ProfileCardSkeletonList: () => null,
}));
jest.mock('@/components/Feed/Feed', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/EntityFollowButton.bloom', () => {
  // `EntityFollowButton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ EntityFollowButton: () => null }))() as Record<string, unknown>;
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
  return { ...mod, EntityFollowButton: asView(mod.EntityFollowButton) };
});
jest.mock('@/components/ProfileHoverCard', () => ({ ProfileHoverCard: () => null }));
jest.mock('@/services/listsService', () => ({
  listsService: { get: (...args: unknown[]) => mockGet(...args) },
}));
jest.mock('@/services/listMutations', () => ({ subscribeToListChanges: () => () => {} }));
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: 'public-list' }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

import AvailableListDetailScreen from '../lists/[id]';

test('waits for a usable session before reading list details, and loads after sign-in', async () => {
  mockGet.mockReturnValue(new Promise(() => {}));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = () => (
    <QueryClientProvider client={client}>
      <AvailableListDetailScreen />
    </QueryClientProvider>
  );
  const renderers: TestRenderer.ReactTestRenderer[] = [];
  await act(async () => {
    renderers.push(TestRenderer.create(screen()));
  });
  const renderer = renderers[0];
  if (!renderer) throw new Error('List detail did not render');
  expect(renderer.root.findAllByProps({ testID: 'sign-in-required-pending' })).not.toHaveLength(0);
  expect(mockGet).not.toHaveBeenCalled();

  mockAuth = { ...mockAuth, isAuthResolved: true, isPrivateApiPending: false };
  await act(async () => {
    mockAuthChanged();
    renderer.update(screen());
  });
  expect(renderer.root.findAllByProps({ testID: 'auth-prompt' })).not.toHaveLength(0);
  expect(mockGet).not.toHaveBeenCalled();

  mockAuth = { ...mockAuth, canUsePrivateApi: true, user: { id: 'viewer' } };
  await act(async () => {
    mockAuthChanged();
    renderer.update(screen());
  });
  expect(mockGet).toHaveBeenCalledWith('public-list');
  await act(async () => renderer.unmount());
  client.clear();
});
