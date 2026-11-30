import { Image } from 'expo-image';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { EMPTY_STATE_ILLUSTRATIONS } from '@/lib/emptyStateIllustrations';
import { EmptyStateArt } from '../EmptyState';

jest.mock('expo-image', () => ({ Image: 'Image' }));

it('draws bundled offline artwork as decoration at the compact dialog size', () => {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<EmptyStateArt name="offline" compact />);
  });

  expect(tree.root.findByType(Image).props).toMatchObject({
    source: EMPTY_STATE_ILLUSTRATIONS.offline,
    'aria-hidden': true,
    alt: '',
    style: { width: 76, height: 76 },
  });
  act(() => tree.unmount());
});
