import TestRenderer, { act } from 'react-test-renderer';
import { commitTag, TagField } from '../LazyTagField.web';
import { preloadTagField } from '../tagFieldLoader.web';

jest.mock('@oxy.so/bloom/tag-field', () => {
  const { Text } = require('react-native');
  return {
    TagField: ({ value }: { value: string[] }) => (
      <Text testID="bloom-tag-field">{value.join(',')}</Text>
    ),
    commitTag: (list: string[], draft: string) => ({ next: [...list, draft.trim()] }),
  };
});

/** Host nodes only: `findAllByProps` also returns the composite that passes the props down. */
const hosts = (tree: TestRenderer.ReactTestRenderer, testID: string) =>
  tree.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);

const props = { label: 'Topics', value: ['a'], onChange: () => undefined };

it('refuses commitTag until the field has loaded', () => {
  expect(() => commitTag(['a'], 'b')).toThrow('before the tag field loaded');
});

it('holds the field height until it loads, then draws it in place', async () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<TagField {...props} />);
  });
  expect(hosts(tree, 'bloom-tag-field')).toHaveLength(0);
  expect(JSON.stringify(tree.toJSON())).toContain('"minHeight":36');
  await act(async () => {
    await preloadTagField();
  });
  expect(hosts(tree, 'bloom-tag-field')[0].props.children).toBe('a');
  act(() => tree.unmount());
});

it('draws a field that mounts after the load straight away, and commits through it', async () => {
  await preloadTagField();
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<TagField {...props} value={['x', 'y']} />);
  });
  expect(hosts(tree, 'bloom-tag-field')[0].props.children).toBe('x,y');
  expect(commitTag(['a'], ' b ')).toEqual({ next: ['a', 'b'] });
  expect(preloadTagField()).toBe(preloadTagField());
  act(() => tree.unmount());
});
