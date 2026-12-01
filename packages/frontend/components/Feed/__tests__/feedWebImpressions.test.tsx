import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import Feed from '../Feed.web';

const mockRows = [
  { kind: 'post', item: { id: 'post-1' } },
  { kind: 'recommendation', id: 'card-1' },
];
const mockTracker = { current: { setVisible: jest.fn(), setHidden: jest.fn() } };
jest.mock('@oxy.so/bloom/app-shell/hooks', () => ({ usePanelScrollContainer: () => null }));
jest.mock('@oxy.so/bloom/list', () => ({
  VirtualList: (props: {
    data: unknown[];
    renderItem: (info: { item: unknown; index: number }) => React.ReactElement | null;
  }) => <>{props.data.map((item, index) => props.renderItem({ item, index }))}</>,
}));
jest.mock('@oxy.so/bloom/scroll', () => ({
  useScrollRestoration: () => ({ restorePending: false }),
}));
jest.mock('@/hooks/useRevealOwnNewPost', () => ({ useRevealOwnNewPost: () => {} }));
jest.mock('@/lib/webTelemetry', () => ({ recordBootMilestone: () => {} }));
jest.mock('@/utils/feedUtils', () => ({ getItemKey: (item: { id: string }) => item.id }));
jest.mock('../feedRows', () => ({
  feedRowKey: (row: { id?: string; item?: { id: string } }) => row.item?.id ?? row.id,
  renderFeedRow: () => null,
}));
jest.mock('../NewPostsPill.bloom', () => {
  // `NewPostsPill`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ NewPostsPill: () => null }))() as Record<string, unknown>;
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
  return { ...mod, NewPostsPill: asView(mod.NewPostsPill) };
});
jest.mock('@oxy.so/bloom/layout', () => ({ useHeaderDockInset: () => 0 }));
jest.mock('../useFeedCore', () => ({
  FeedErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
  areFeedPropsEqual: () => false,
  useFeedCore: (props: object) => ({
    props,
    theme: { colors: { border: 'gray' } },
    feedRows: mockRows,
    feedState: { hasMore: false, feedScrollKey: 'following' },
    newPosts: { count: 0, overflow: false, dismiss: () => {} },
    impressionTracker: mockTracker,
  }),
}));

it('tracks impressions for post rows only and closes them when a row unmounts', () => {
  const observed: { getAttribute: (name: string) => string | null }[] = [];
  let report: (entries: object[]) => void = () => {};
  global.IntersectionObserver = class {
    constructor(callback: (entries: object[]) => void) {
      report = callback;
    }
    observe = (node: (typeof observed)[number]) => observed.push(node);
    unobserve = jest.fn();
  } as unknown as typeof IntersectionObserver;

  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<Feed type="following" />, {
      createNodeMock: (element) => ({
        getAttribute: (name: string) => (element.props as Record<string, string>)[name] ?? null,
      }),
    });
  });
  expect(observed.map((node) => node.getAttribute('data-post-uri'))).toEqual(['post-1']);

  report([{ target: observed[0], isIntersecting: true, intersectionRatio: 0.6 }]);
  expect(mockTracker.current.setVisible).toHaveBeenCalledWith('post-1');

  act(() => renderer.unmount());
  expect(mockTracker.current.setHidden).toHaveBeenCalledWith('post-1');
});
