import TestRenderer, { act } from 'react-test-renderer';
import { Image } from 'expo-image';
import { View } from 'react-native';
import VideoPlayerSlot from '../VideoPlayerSlot.web';

let mockPending: Promise<void> | undefined;
const mockPlayed = jest.fn();

jest.mock('expo-image', () => ({ Image: 'Poster' }));
jest.mock('../VideoPlayer', () => ({
  __esModule: true,
  default: (props: { src: string }) => {
    if (mockPending) throw mockPending;
    mockPlayed(props.src);
    return null;
  },
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

it('holds the video frame, respects the cover and starts only the latest source on load', async () => {
  let ready!: () => void;
  mockPending = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const style = { width: 280, height: 158 };
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <VideoPlayerSlot src="preview" style={style} poster="cover" contentFit="cover" />,
    );
  });
  expect(tree.root.findByType(View).props.style).toEqual(style);
  expect(tree.root.findByType(Image).props).toMatchObject({ source: 'cover', contentFit: 'cover' });

  await act(async () => {
    tree.update(<VideoPlayerSlot src="private" style={style} poster="secret" concealed />);
  });
  expect(tree.root.findAllByType(Image)).toHaveLength(0);
  expect(mockPlayed).not.toHaveBeenCalled();

  await act(async () => {
    mockPending = undefined;
    ready();
  });
  expect(mockPlayed).toHaveBeenCalledTimes(1);
  expect(mockPlayed).toHaveBeenCalledWith('private');
  act(() => tree.unmount());
});
