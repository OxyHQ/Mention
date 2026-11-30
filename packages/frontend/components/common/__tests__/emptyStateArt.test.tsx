import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { SvgXml } from 'react-native-svg';
import { EmptyStateArt } from '../EmptyState';

jest.mock('react-native-svg', () => ({ SvgXml: 'SvgXml' }));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { primaryLight: '#f4eaff', vivid: '#ba35aa', secondary: '#0077aa' } }),
}));

it('draws bundled offline SVG as decoration at the compact dialog size', async () => {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<EmptyStateArt name="offline" compact />);
  });

  expect(tree.root.findByType(SvgXml).props).toMatchObject({
    xml: expect.stringMatching(/<svg.*fill="rgb\(/),
    'aria-hidden': true,
    width: 76,
    height: 76,
  });
  act(() => tree.unmount());
});
