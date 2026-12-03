import TestRenderer, { act } from 'react-test-renderer';
import { TopicPicker } from '../LazyTopicPicker.web';
import { preloadTopicPicker } from '../topicPickerLoader.web';

jest.mock('../TopicPicker', () => {
  const { Text } = require('react-native');
  return {
    TopicPicker: ({ query }: { query: string }) => <Text testID="topic-picker">{query}</Text>,
  };
});
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `SettingsSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View } = require('react-native');
    return { SettingsSkeleton: () => <View testID="settings-skeleton" /> };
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
  return { ...mod, SettingsSkeleton: asView(mod.SettingsSkeleton) };
});

/** Host nodes only: `findAllByProps` also returns the composite that passes the props down. */
const hosts = (tree: TestRenderer.ReactTestRenderer, testID: string) =>
  tree.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);

it("shows the picker's own loading skeleton until it loads, then draws it in place", async () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<TopicPicker query="jazz" />);
  });
  expect(hosts(tree, 'topic-picker')).toHaveLength(0);
  expect(hosts(tree, 'settings-skeleton')).toHaveLength(1);
  await act(async () => {
    await preloadTopicPicker();
  });
  expect(hosts(tree, 'topic-picker')[0].props.children).toBe('jazz');
  expect(hosts(tree, 'settings-skeleton')).toHaveLength(0);
  act(() => tree.unmount());
});

it('draws a picker that mounts after the load straight away, with no skeleton', async () => {
  await preloadTopicPicker();
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<TopicPicker query="" />);
  });
  expect(hosts(tree, 'topic-picker')).toHaveLength(1);
  expect(hosts(tree, 'settings-skeleton')).toHaveLength(0);
  expect(preloadTopicPicker()).toBe(preloadTopicPicker());
  act(() => tree.unmount());
});
