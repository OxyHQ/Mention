import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import {
  EMPTY_STATE_ILLUSTRATIONS,
  type EmptyStateIllustration,
} from '@/lib/emptyStateIllustrations';
import { EmptyStateArt } from '../EmptyState.bloom';
import { toElement } from '@oxy.so/bloom-language';

// The language's core (which the .bloom EmptyState loads) draws Bloom's spinner with the rest of the SVG module.
jest.mock('react-native-svg', () => ({
  ...jest.requireActual('react-native-svg'),
  SvgXml: 'SvgXml',
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { primaryLight: '#f4eaff', vivid: '#ba35aa', secondary: '#0077aa' } }),
}));

it('draws bundled offline SVG as decoration at the compact dialog size', async () => {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(toElement(EmptyStateArt({ name: 'offline', compact: true })));
  });

  expect(tree.root.findByType(SvgXml).props).toMatchObject({
    xml: expect.stringMatching(/<svg.*fill="rgb\(/),
    'aria-hidden': true,
    width: 76,
    height: 76,
  });
  act(() => tree.unmount());
});

it('loads distinct SVGs with marked paint for every empty-state entry', async () => {
  const names = Object.keys(EMPTY_STATE_ILLUSTRATIONS) as EmptyStateIllustration[];
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <View>{names.map((name) => toElement(EmptyStateArt({ name }), name))}</View>,
    );
  });

  const images = tree.root.findAllByType(SvgXml);
  expect(images).toHaveLength(names.length);
  const sources = images.map(({ props }) => {
    expect(props.xml).toMatch(/^<svg\b/);
    expect(props.xml).toMatch(/ (?:fill|stroke|stop-color)="rgb\(/);
    return props.xml;
  });
  expect(new Set(sources).size).toBe(names.length);
  act(() => tree.unmount());
});
