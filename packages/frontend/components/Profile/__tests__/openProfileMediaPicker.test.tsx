import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { openProfileMediaPicker } from '../openProfileMediaPicker';

const mockPresent = jest.fn();
const mockLoad = jest.fn();
const mockDismiss = jest.fn();
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `FormSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ FormSkeleton: () => null }))() as Record<string, unknown>;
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
jest.mock('@/utils/sheet', () => ({ presentSheet: (...args: unknown[]) => mockPresent(...args) }));
jest.mock('../MediaPickerSheet', () => {
  mockLoad();
  return {
    MediaPickerSheet: ({
      currentMedia,
      onClose,
    }: {
      currentMedia: { title: string };
      onClose: () => void;
    }) => {
      const React = jest.requireActual<typeof import('react')>('react');
      const { Text: NativeText } =
        jest.requireActual<typeof import('react-native')>('react-native');
      return React.createElement(NativeText, { onPress: onClose }, currentMedia.title);
    },
  };
});

it('loads the picker on demand with the selected media and lets it close the surface', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  expect(mockLoad).not.toHaveBeenCalled();
  openProfileMediaPicker({
    type: 'song',
    syraTrackId: 'track',
    title: 'Selected song',
    artist: 'Artist',
    previewUrl: 'https://example.test/preview',
    startSec: 0,
  });
  expect(mockPresent).toHaveBeenCalledTimes(1);
  expect(mockLoad).not.toHaveBeenCalled();

  const render = mockPresent.mock.calls[0][0];
  const rendered: { current: TestRenderer.ReactTestRenderer | null } = { current: null };
  act(() => {
    rendered.current = TestRenderer.create(render({ dismiss: mockDismiss }));
  });
  const renderer = rendered.current;
  if (!renderer) throw new Error('Media picker did not render');
  expect(renderer.root.findByType(Text).props.children).toBe('profile.media.title');
  await act(async () => {
    await Promise.resolve();
  });
  const title = renderer.root.findByType(Text);
  expect(title.props.children).toBe('Selected song');
  act(() => title.props.onPress());
  expect(mockDismiss).toHaveBeenCalledTimes(1);
  act(() => renderer.unmount());
});
