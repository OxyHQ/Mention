import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import { ExternalEmbedPoster } from '../ExternalEmbedPoster.bloom';

jest.mock('expo-image', () => ({ Image: 'ExpoImage' }));
jest.mock('@oxy.so/bloom/loading', () => ({ SpinnerIcon: 'SpinnerIcon' }));
jest.mock('@oxy.so/bloom/icons/RiPlayFill', () => ({ RiPlayFill: 'RiPlayFill' }));

const THUMB_A = 'https://cdn.example.com/a.jpg';
const THUMB_B = 'https://cdn.example.com/b.jpg';

/** The play surface: the one button the poster draws. */
function playButton(tree: ReactTestRenderer) {
  return tree.root.find(
    (node) => typeof node.type !== 'string' && node.props.accessibilityRole === 'button',
  );
}

function poster(props: {
  thumb?: string;
  active?: boolean;
  loading?: boolean;
  onPressPlay?: () => void;
}) {
  return toElement(
    ExternalEmbedPoster({
      thumb: props.thumb,
      active: props.active ?? false,
      loading: props.loading ?? false,
      onPressPlay: props.onPressPlay ?? (() => undefined),
    }),
  );
}

async function draw(element: ReturnType<typeof poster>): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

it('draws the proxied thumbnail and a play button that starts the player', async () => {
  const onPressPlay = jest.fn();
  const tree = await draw(poster({ thumb: THUMB_A, onPressPlay }));

  const image = tree.root.findByType('ExpoImage' as never);
  const sources = image.props.source as { uri: string }[];
  expect(sources.length).toBeGreaterThan(0);
  for (const source of sources) expect(source.uri).not.toBe('');
  expect(tree.root.findAllByType('RiPlayFill' as never)).toHaveLength(1);

  act(() => playButton(tree).props.onPress());
  expect(onPressPlay).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});

it('drops a thumbnail that failed, and tries a new one on its first frame', async () => {
  const tree = await draw(poster({ thumb: THUMB_A }));

  act(() => tree.root.findByType('ExpoImage' as never).props.onError());
  expect(tree.root.findAllByType('ExpoImage' as never)).toHaveLength(0);
  // The scrim and the play button stay.
  expect(tree.root.findAllByType('RiPlayFill' as never)).toHaveLength(1);

  await act(async () => tree.update(poster({ thumb: THUMB_B })));
  expect(tree.root.findAllByType('ExpoImage' as never)).toHaveLength(1);
  act(() => tree.unmount());
});

it('shows a spinner while the player loads, and nothing once it has loaded', async () => {
  const onPressPlay = jest.fn();
  const tree = await draw(poster({ thumb: THUMB_A, active: true, loading: true, onPressPlay }));

  expect(tree.root.findAllByType('SpinnerIcon' as never)).toHaveLength(1);
  expect(tree.root.findAllByType('RiPlayFill' as never)).toHaveLength(0);
  expect(playButton(tree).props.onPress).toBeUndefined();

  await act(async () =>
    tree.update(poster({ thumb: THUMB_A, active: true, loading: false, onPressPlay })),
  );
  expect(tree.toJSON()).toBeNull();
  act(() => tree.unmount());
});

it('draws no image without a thumbnail', async () => {
  const tree = await draw(poster({}));
  expect(tree.root.findAllByType('ExpoImage' as never)).toHaveLength(0);
  expect(tree.root.findAllByType('RiPlayFill' as never)).toHaveLength(1);
  act(() => tree.unmount());
});
