import TestRenderer, { act } from 'react-test-renderer';
import { preloadCompactReplyComposer } from '../compactReplyComposerLoader.web';
import { CompactReplyComposer } from '../LazyCompactReplyComposer.web';

jest.mock('../CompactReplyComposer', () => {
  const { Text } = require('react-native');
  return {
    CompactReplyComposer: ({ postId }: { postId: string }) => (
      <Text testID="compact-reply">{postId}</Text>
    ),
  };
});

/** Host nodes only: `findAllByProps` also returns the composite that passes the props down. */
const hosts = (tree: TestRenderer.ReactTestRenderer, testID: string) =>
  tree.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);

it("holds the composer's height until it loads, then draws it in place", async () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<CompactReplyComposer postId="p1" />);
  });
  expect(hosts(tree, 'compact-reply')).toHaveLength(0);
  expect(JSON.stringify(tree.toJSON())).toContain('"minHeight":44');
  await act(async () => {
    await preloadCompactReplyComposer();
  });
  expect(hosts(tree, 'compact-reply')[0].props.children).toBe('p1');
  act(() => tree.unmount());
});

it('draws a composer that mounts after the load straight away', async () => {
  await preloadCompactReplyComposer();
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<CompactReplyComposer postId="p2" />);
  });
  expect(hosts(tree, 'compact-reply')[0].props.children).toBe('p2');
  expect(preloadCompactReplyComposer()).toBe(preloadCompactReplyComposer());
  act(() => tree.unmount());
});
