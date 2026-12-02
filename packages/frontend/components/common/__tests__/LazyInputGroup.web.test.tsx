import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { preloadInputGroup } from '../inputGroupLoader.web';
import { InputGroup, InputGroupAddon } from '../LazyInputGroup.web';

// Bloom's group places its addons by element type, so the mock reports, in
// order, which of its children are Bloom's own addon.
jest.mock('@oxy.so/bloom/input-group', () => {
  const React = require('react');
  const { View } = require('react-native');
  const InputGroupAddon = ({ children }: { children: unknown }) => (
    <View testID="bloom-addon">{children}</View>
  );
  const InputGroup = ({ children }: { children: unknown }) => {
    const kinds = React.Children.toArray(children)
      .map((child: { type?: unknown }) => (child.type === InputGroupAddon ? 'addon' : 'other'))
      .join(',');
    return (
      <View testID="bloom-input-group" accessibilityLabel={kinds}>
        {children}
      </View>
    );
  };
  return { InputGroup, InputGroupAddon };
});

/** Host nodes only: `findAllByProps` also returns the composite that passes the props down. */
const hosts = (tree: TestRenderer.ReactTestRenderer, testID: string) =>
  tree.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);

function PollOption({ removable }: { removable: boolean }) {
  return (
    <InputGroup>
      <InputGroupAddon>
        <Text>1</Text>
      </InputGroupAddon>
      <Text>input</Text>
      {removable && (
        <InputGroupAddon>
          <Text>x</Text>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}

it('draws a lone addon only once the group has loaded', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <InputGroupAddon>
        <Text>@</Text>
      </InputGroupAddon>,
    );
  });
  expect(tree.toJSON()).toBeNull();
  act(() => tree.unmount());
});

it("holds the group's height until it loads, then draws Bloom's group with Bloom's addons", async () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <>
        <PollOption removable />
        <InputGroup size="lg">
          <Text>input</Text>
        </InputGroup>
      </>,
    );
  });
  expect(hosts(tree, 'bloom-input-group')).toHaveLength(0);
  const loading = JSON.stringify(tree.toJSON());
  expect(loading).toContain('"minHeight":36');
  expect(loading).toContain('"minHeight":44');
  await act(async () => {
    await preloadInputGroup();
  });
  expect(hosts(tree, 'bloom-input-group')[0].props.accessibilityLabel).toBe('addon,other,addon');
  expect(hosts(tree, 'bloom-input-group')[1].props.accessibilityLabel).toBe('other');
  expect(hosts(tree, 'bloom-addon')).toHaveLength(2);
  act(() => tree.unmount());
});

it('draws a group that mounts after the load straight away, and skips absent addons', async () => {
  await preloadInputGroup();
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<PollOption removable={false} />);
  });
  expect(hosts(tree, 'bloom-input-group')[0].props.accessibilityLabel).toBe('addon,other');
  act(() => {
    tree.update(
      <InputGroupAddon>
        <Text>@</Text>
      </InputGroupAddon>,
    );
  });
  expect(hosts(tree, 'bloom-addon')).toHaveLength(1);
  expect(preloadInputGroup()).toBe(preloadInputGroup());
  act(() => tree.unmount());
});
