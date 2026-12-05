import TestRenderer, { act } from 'react-test-renderer';
import { CommunitiesPreviewGate, useCommunitiesPreview } from '../useCommunitiesPreview.bloom';
import { toElement, Embed } from '@oxy.so/bloom-language/core';

let mockUsername: string | undefined;
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: mockUsername ? { username: mockUsername } : undefined }),
}));
jest.mock('@/components/NotFoundScreen.bloom', () => {
  // `NotFoundScreen`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ __esModule: true, NotFoundScreen: () => 'not-found' }))() as Record<
    string,
    unknown
  >;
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
  return { ...mod, NotFoundScreen: asView(mod.NotFoundScreen) };
});

function render(element: React.ReactElement): string {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(element);
  });
  return JSON.stringify(renderer.toJSON());
}

describe('communities preview', () => {
  it('is on for the preview accounts only, and off when signed out', () => {
    const verdict = (username?: string) => {
      mockUsername = username;
      let result = false;
      function Probe() {
        result = useCommunitiesPreview();
        return null;
      }
      render(<Probe />);
      return result;
    };
    expect(verdict('nate')).toBe(true);
    expect(verdict('oxy')).toBe(true);
    expect(verdict('ada')).toBe(false);
    expect(verdict(undefined)).toBe(false);
  });

  it('gates a page: the page itself inside the preview, the page that does not exist outside', () => {
    mockUsername = 'nate';
    expect(
      render(toElement(CommunitiesPreviewGate({ children: Embed(<>communities-page</>) }))),
    ).toContain('communities-page');
    mockUsername = 'ada';
    expect(
      render(toElement(CommunitiesPreviewGate({ children: Embed(<>communities-page</>) }))),
    ).toBe('"not-found"');
  });
});
