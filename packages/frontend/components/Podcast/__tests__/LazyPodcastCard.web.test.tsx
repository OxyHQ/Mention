import TestRenderer, { act } from 'react-test-renderer';
import { PodcastCard } from '../LazyPodcastCard.web';

const mockLoadCard = jest.fn();

jest.mock('../PodcastCard', () => {
  mockLoadCard();
  return { PodcastCard: (props: object) => require('react').createElement('PodcastCard', props) };
});
jest.mock('@oxy.so/bloom/skeleton', () => ({ Region: 'Region', Box: 'Box' }));

it('waits for first display and preserves both the attachment and profile footprint while loading', async () => {
  expect(mockLoadCard).not.toHaveBeenCalled();
  const onPress = jest.fn();
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <>
        <PodcastCard title="Attachment" onPress={onPress} width="100%" height={248} />
        <PodcastCard title="Profile" variant="full" />
      </>,
    );
  });
  expect(tree.root.findAllByProps({ borderRadius: 16 }).map(({ props }) => props.height)).toEqual([
    248, 80,
  ]);
  await act(async () => {});
  expect(mockLoadCard).toHaveBeenCalledTimes(1);
  expect(tree.root.findAllByProps({ borderRadius: 16 })).toHaveLength(0);
  const cards = tree.root.findAll((node) => String(node.type) === 'PodcastCard');
  expect(cards.map(({ props }) => props.title)).toEqual(['Attachment', 'Profile']);
  act(() => cards[0].props.onPress());
  expect(onPress).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});
