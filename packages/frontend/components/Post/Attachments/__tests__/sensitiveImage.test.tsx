import TestRenderer, { act } from 'react-test-renderer';
import { resetReaderState } from '@/stores/readerStateStore';
import PostAttachmentMedia from '../PostAttachmentMedia';

jest.mock('@/components/common/VideoPlayer', () => ({ __esModule: true, default: () => null }));
jest.mock('@oxy.so/bloom/media-inset-border', () => ({ MediaInsetBorder: () => null }));
jest.mock('@oxy.so/bloom/icons/OxyEyeOff', () => ({ OxyEyeOff: () => null }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: {} }) }));
jest.mock('@oxy.so/bloom/image-aspect-ratio-cache', () => ({
  getAspectRatio: () => undefined,
  hasAspectRatio: () => false,
  setAspectRatio: jest.fn(),
  DEFAULT_ASPECT_RATIO: 1,
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-blur', () => ({ BlurView: () => null }));

it('offers reveal as the only action before exposing a sensitive photo and its description', () => {
  const open = jest.fn();
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <PostAttachmentMedia
        postId="sensitive-post"
        mediaId="photo"
        type="image"
        src="https://example.invalid/photo"
        alt="Photo description"
        sensitive
        onPress={open}
      />,
    );
  });
  const photo = tree.root.findByProps({ accessible: false, focusable: false }).props;
  const reveal = tree.root.findByProps({ accessibilityLabel: 'post.sensitiveContentTap' }).props;
  const altLabel = () => tree.root.findAllByProps({ children: 'ALT' });
  expect(altLabel()).toHaveLength(0);
  expect(photo).toMatchObject({ accessible: false, focusable: false });
  expect(photo.accessibilityLabel).toBeUndefined();
  expect(photo.onPress).toBeUndefined();
  expect(tree.root.findAllByProps({ 'aria-hidden': true }).length).toBeGreaterThan(0);
  expect(reveal.accessibilityLabel).toBe('post.sensitiveContentTap');
  act(() => reveal.onPress());
  expect(open).not.toHaveBeenCalled();
  expect(tree.root.findAllByProps({ accessibilityLabel: 'post.sensitiveContentTap' })).toHaveLength(
    0,
  );
  const visible = tree.root.findByProps({ accessibilityRole: 'imagebutton' }).props;
  expect(visible).toMatchObject({
    accessible: true,
    focusable: true,
    accessibilityLabel: 'Photo description',
  });
  expect(visible.onPress).toEqual(expect.any(Function));
  // The label says a description exists; it lies outside the picture it is about.
  expect(altLabel().length).toBeGreaterThan(0);
  expect(
    tree.root.findByProps({ accessibilityRole: 'imagebutton' }).findAllByProps({ children: 'ALT' }),
  ).toHaveLength(0);
  act(() => tree.unmount());
  resetReaderState();
});
