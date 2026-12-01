import type { ReactElement } from 'react';
import type * as TestRendererModule from 'react-test-renderer';

const mockLoadFixtures = jest.fn();
const mockFixtureScreen = () => null;
jest.mock('@/components/payments/CheckoutPlaygroundScreen.bloom', () => {
  // `CheckoutPlayground`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    mockLoadFixtures();
    return { __esModule: true, CheckoutPlayground: mockFixtureScreen };
  })() as Record<string, unknown>;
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
  return { ...mod, CheckoutPlayground: asView(mod.CheckoutPlayground) };
});
jest.mock('@oxy.so/bloom/typography', () => ({
  ...jest.requireActual('@oxy.so/bloom/typography'),
  Text: 'Text',
}));

const initialDevelopment = __DEV__;
afterEach(() => {
  Object.defineProperty(globalThis, '__DEV__', { configurable: true, value: initialDevelopment });
});

type LoadedRoute = {
  view: ReactElement<{ children?: string }>;
  /** How many of the fixture module's playground views the drawn route holds. */
  playgrounds: number;
};

function loadRoute(development: boolean): LoadedRoute {
  Object.defineProperty(globalThis, '__DEV__', { configurable: true, value: development });
  let result: LoadedRoute | undefined;
  jest.isolateModules(() => {
    const Route = require('@/app/(app)/checkout-playground').default;
    const view: ReactElement<{ children?: string }> = Route();
    // The route requires the fixture module when it draws the playground, not
    // at import: it is drawn, with this module registry's React, to reach it.
    const TestRenderer = require('react-test-renderer') as typeof TestRendererModule;
    let tree!: TestRendererModule.ReactTestRenderer;
    TestRenderer.act(() => {
      tree = TestRenderer.create(view);
    });
    // Read the fixture module only once the route has loaded it, so a
    // production draw is never the thing that loads it.
    const playgrounds =
      mockLoadFixtures.mock.calls.length > 0
        ? tree.root.findAllByType(
            require('@/components/payments/CheckoutPlaygroundScreen.bloom').CheckoutPlayground,
          ).length
        : 0;
    TestRenderer.act(() => tree.unmount());
    result = { view, playgrounds };
  });
  if (!result) throw new Error('Checkout playground route did not return a view');
  return result;
}

it('does not load fixture code or assets in a production build', () => {
  mockLoadFixtures.mockClear();
  const { view, playgrounds } = loadRoute(false);
  expect(mockLoadFixtures).not.toHaveBeenCalled();
  expect(playgrounds).toBe(0);
  expect(view.type).toBe('Text');
  expect(view.props.children).toBe('Not available');
});

it('loads the development fixture screen behind the build-time gate', () => {
  mockLoadFixtures.mockClear();
  const { playgrounds } = loadRoute(true);
  expect(mockLoadFixtures).toHaveBeenCalledTimes(1);
  expect(playgrounds).toBe(1);
});
