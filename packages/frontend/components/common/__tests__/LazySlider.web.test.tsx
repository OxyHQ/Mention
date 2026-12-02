import TestRenderer, { act } from 'react-test-renderer';
import { preloadSlider, Slider } from '../LazySlider.web';

jest.mock('@oxy.so/bloom/slider', () => {
  const { Text } = require('react-native');
  return { Slider: ({ value }: { value: number }) => <Text testID="bloom-slider">{value}</Text> };
});

const props = { value: 3, minimumValue: 0, maximumValue: 10, onValueChange: () => undefined };

it('holds the track height until the slider loads, then draws it in place', async () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<Slider {...props} />);
  });
  expect(tree.root.findAllByProps({ testID: 'bloom-slider' })).toHaveLength(0);
  expect(JSON.stringify(tree.toJSON())).toContain('"height":32');
  await act(async () => {
    await preloadSlider();
  });
  expect(tree.root.findByProps({ testID: 'bloom-slider' }).props.children).toBe(3);
  act(() => tree.unmount());
});

it('draws a slider that mounts after the load straight away, with no fallback', async () => {
  await preloadSlider();
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<Slider {...props} value={7} />);
  });
  expect(tree.root.findByProps({ testID: 'bloom-slider' }).props.children).toBe(7);
  expect(preloadSlider()).toBe(preloadSlider());
  act(() => tree.unmount());
});
