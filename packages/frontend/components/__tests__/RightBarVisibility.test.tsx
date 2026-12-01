import TestRenderer, { act } from 'react-test-renderer';
import { RightBar } from '../RightBar';

let mockPanel = { active: true, visibilityReady: false };
const mockStart = jest.fn();
const mockStop = jest.fn();

jest.mock('@oxy.so/bloom/app-shell', () => ({ useAppShellPanel: () => mockPanel }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/utils/openExternalLink', () => ({ openExternalLink: jest.fn() }));
jest.mock('../videos/LazyVideoReplies.bloom', () => {
  // `LazyVideoReplies`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ LazyVideoReplies: () => null }))() as Record<string, unknown>;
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
  return { ...mod, LazyVideoReplies: asView(mod.LazyVideoReplies) };
});
jest.mock('../widgets/WidgetManager', () => ({
  WidgetManager: () => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => {
      mockStart();
      return () => mockStop();
    }, []);
    return null;
  },
}));
jest.mock('../SearchBar.bloom', () => {
  // `SearchBar`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    SearchBar: () => {
      const React = jest.requireActual<typeof import('react')>('react');
      const { TextInput } = jest.requireActual<typeof import('react-native')>('react-native');
      const [value, setValue] = React.useState('');
      return React.createElement(TextInput, { testID: 'search', value, onChangeText: setValue });
    },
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
  return { ...mod, SearchBar: asView(mod.SearchBar) };
});

it('suspends hidden rail effects and preserves its state when it returns', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const rendered: { current: TestRenderer.ReactTestRenderer | null } = { current: null };
  act(() => {
    rendered.current = TestRenderer.create(<RightBar />);
  });
  const renderer = rendered.current;
  if (!renderer) throw new Error('Right bar did not render');
  expect(mockStart).not.toHaveBeenCalled();

  mockPanel = { active: true, visibilityReady: true };
  act(() => renderer.update(<RightBar />));
  expect(mockStart).toHaveBeenCalledTimes(1);
  act(() => renderer.root.findByProps({ testID: 'search' }).props.onChangeText('retained'));

  mockPanel = { active: false, visibilityReady: true };
  act(() => renderer.update(<RightBar />));
  expect(mockStop).toHaveBeenCalledTimes(1);
  mockPanel = { active: true, visibilityReady: true };
  act(() => renderer.update(<RightBar />));
  expect(mockStart).toHaveBeenCalledTimes(2);
  expect(renderer.root.findByProps({ testID: 'search' }).props.value).toBe('retained');
  act(() => renderer.unmount());
});
