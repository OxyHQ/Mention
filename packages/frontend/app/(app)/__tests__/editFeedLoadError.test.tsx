import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Text as MockText } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import EditFeedScreen from '../feeds/[id]/edit';

const mockGet = jest.fn();

jest.mock('@/services/customFeedsService', () => ({
  customFeedsService: { get: (id: string) => mockGet(id) },
}));
jest.mock('@/lib/navigation/router', () => ({
  useLocalSearchParams: () => ({ id: 'feed-1' }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: 'owner-1' }, isAuthResolved: true, canUsePrivateApi: true }),
}));
jest.mock('@oxy.so/bloom/screen', () => ({ useScreenBack: () => jest.fn() }));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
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
  // `FormSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    FormSkeleton: () => <MockText testID="loading" />,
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
  return { ...mod, FormSkeleton: asView(mod.FormSkeleton) };
});
jest.mock('@/components/feeds/LazyFeedBuilder', () => {
  return function MockFeedBuilder() {
    return <MockText testID="editor" />;
  };
});
jest.mock('@/components/common/EmptyState.bloom', () => ({
  EmptyState: ({ error }: { error?: { onRetry: () => Promise<void> } }) => (
    <MockText testID={error ? 'load-error' : 'access-denied'} onPress={error?.onRetry} />
  ),
}));

it('replaces the loading state with a retry after an initial feed read fails', async () => {
  mockGet.mockRejectedValueOnce(new Error('network unavailable'));
  mockGet.mockResolvedValueOnce({ ownerOxyUserId: 'owner-1' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree!: ReactTestRenderer;

  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <EditFeedScreen />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(tree.root.findAllByProps({ testID: 'loading' })).toHaveLength(0);
  const error = tree.root.findAllByProps({ testID: 'load-error' })[0];
  expect(error).toBeDefined();

  await act(async () => {
    await error.props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(mockGet.mock.calls).toEqual([['feed-1'], ['feed-1']]);
  expect(tree.root.findAllByProps({ testID: 'editor' }).length).toBeGreaterThan(0);
  act(() => tree.unmount());
});
