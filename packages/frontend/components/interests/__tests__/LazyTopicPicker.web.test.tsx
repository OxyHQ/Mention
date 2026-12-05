import TestRenderer, { act } from 'react-test-renderer';
import { TopicPicker } from '../LazyTopicPicker.web';
import { preloadTopicPicker } from '../topicPickerLoader.web';

jest.mock('../TopicPicker.bloom', () => {
  const { Text } = require('react-native');
  const { Embed } = require('@oxy.so/bloom-language/core');
  return {
    // A Bloom view: a node, which the lazy boundary draws as an element.
    TopicPicker: ({ query }: { query: string }) =>
      Embed(<Text testID="topic-picker">{query}</Text>),
  };
});
jest.mock('@/components/loading/ContentSkeleton', () => {
  const { View } = require('react-native');
  return { SettingsSkeleton: () => <View testID="settings-skeleton" /> };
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
