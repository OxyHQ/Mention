import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import PostInsightsSheet from '../PostInsightsSheet';
import { insightsService } from '@/services/insightsService';

let mockViewer = 'viewer-a';
let mockPrivateApi = false;
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: mockViewer }, canUsePrivateApi: mockPrivateApi }),
}));
jest.mock('@/services/insightsService', () => ({
  insightsService: { getPostInsights: jest.fn() },
}));
jest.mock('@/services/commerceService', () => ({ commerceService: { metrics: jest.fn() } }));
jest.mock('@/stores/postsStore', () => ({ usePostSelector: () => undefined }));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: 'PageHeader' }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/chart-cards', () => ({
  BarListCard: 'BarListCard',
  ChartCardSurface: 'ChartCardSurface',
  ChartHeadline: 'ChartHeadline',
  ChartStatTiles: 'ChartStatTiles',
}));
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `InsightsSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ InsightsSkeleton: 'InsightsSkeleton' }))() as Record<string, unknown>;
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
  return { ...mod, InsightsSkeleton: asView(mod.InsightsSkeleton) };
});
jest.mock('@/components/common/EmptyState.bloom', () => {
  // Mention's EmptyState is a .bloom view: a .bloom importer calls it, a TS one draws it. Either way
  // the stand-in is an element of its own type (`findByType(EmptyState)`) drawing the host `EmptyState`.
  const React = require('react');
  function EmptyState(props: Record<string, unknown>): unknown {
    return props.__drawn
      ? React.createElement('EmptyState', props)
      : React.createElement(EmptyState, { ...props, __drawn: true });
  }
  return { EmptyState };
});

it('keeps private analytics disabled until the session is ready and partitions cache by viewer', async () => {
  const getInsights = jest.mocked(insightsService.getPostInsights);
  getInsights.mockReset();
  getInsights.mockImplementation(
    async () =>
      ({
        stats: {
          views: mockViewer === 'viewer-a' ? 100 : 200,
          likes: 1,
          replies: 2,
          boosts: 0,
          shares: 0,
          quotes: 0,
        },
        engagement: { totalInteractions: 3, engagementRate: 3, reach: 0 },
      }) as Awaited<ReturnType<typeof insightsService.getPostInsights>>,
  );
  mockViewer = 'viewer-a';
  mockPrivateApi = false;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <PostInsightsSheet postId="post-1" onClose={jest.fn()} />
    </QueryClientProvider>
  );
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(tree());
  });
  expect(getInsights).not.toHaveBeenCalled();
  mockPrivateApi = true;
  await act(async () => {
    renderer?.update(tree());
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(getInsights).toHaveBeenCalledTimes(1);
  mockViewer = 'viewer-b';
  await act(async () => {
    renderer?.update(tree());
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(getInsights).toHaveBeenCalledTimes(2);
  expect(getInsights).toHaveBeenLastCalledWith('post-1');
  const populated = client
    .getQueryCache()
    .getAll()
    .filter((query) => query.state.data !== undefined);
  expect(populated).toHaveLength(2);
  await act(async () => renderer?.unmount());
  client.clear();
});
