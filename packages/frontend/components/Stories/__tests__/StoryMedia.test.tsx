import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { StyleSheet } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Image } from 'expo-image';
import type { HydratedStory, StoryLayer, StorySharedPost } from '@mention/shared-types/story';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { PlaybackVideoView } from '@/components/common/PlaybackVideoView';
import { StoryLayers, StoryMedia } from '../StoryMedia';

const mockAuth = { user: { id: 'reader' }, canUsePrivateApi: true };
const mockPlayer = { duration: 8, muted: true };
const mockEvents = new Map<string, (args: Record<string, unknown>) => void>();
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  useEventListener: (_: unknown, name: string, handler: () => void) =>
    mockEvents.set(name, handler),
}));
jest.mock('expo-video', () => ({ useVideoPlayer: () => mockPlayer }));
jest.mock('@/components/common/PlaybackVideoView', () => ({ PlaybackVideoView: () => null }));
jest.mock('@/lib/hlsPlayback', () => ({ needsJsHlsDecoder: () => false }));
jest.mock('@/utils/videoSource', () => ({ videoSourceFor: (uri: string) => ({ uri }) }));
jest.mock('@oxy.so/bloom/video-playback', () => ({
  useVideoPlayback: () => ({ shouldPlay: true, claimActive: () => {} }),
  useVideoPlaybackControl: () => false,
}));

const post = {
  id: 'shared',
  available: true,
  user: { id: 'author', username: 'creator', name: { displayName: 'Creator' } },
  text: 'A short post',
} as StorySharedPost;
const story: HydratedStory = {
  id: 'original',
  kind: 'post',
  fit: 'cover',
  audience: 'followers',
  sharedPost: post,
  createdAt: '2026-12-20',
  expiresAt: '2099-01-01',
  seen: false,
  liked: false,
  overlays: [],
};
const props = {
  viewer: 'reader',
  open: jest.fn(),
  onReady: jest.fn(),
  onError: jest.fn(),
  onProgress: jest.fn(),
  onEnd: jest.fn(),
  muted: true,
  paused: false,
  failed: false,
  separateLayers: true,
};
let tree: ReactTestRenderer;
function render(
  item: HydratedStory,
  overrides: Partial<React.ComponentProps<typeof StoryMedia>> = {},
) {
  act(() => {
    tree = create(
      <BloomThemeProvider fonts={false}>
        <StoryMedia {...props} item={item} {...overrides} />
      </BloomThemeProvider>,
    );
  });
}
const byId = (testID: string) => tree.root.findByProps({ testID }).props;
const has = (testID: string) => tree.root.findAllByProps({ testID }).length > 0;

beforeEach(() => {
  jest.clearAllMocks();
  mockEvents.clear();
  mockAuth.canUsePrivateApi = true;
  signInAs('reader');
});
afterEach(() => {
  act(() => tree?.unmount());
  signOutForTests();
});

it('centres a shared post and gives the post and author distinct destinations', () => {
  render(story);
  const style = StyleSheet.flatten(byId('story-shared-card').style);
  expect(style).toMatchObject({ width: '80%', aspectRatio: 0.8 });
  expect(parseFloat(style.left)).toBeCloseTo(10);
  expect(JSON.stringify(tree.toJSON())).toContain(post.text);
  byId('story-shared-author').onPress();
  byId('story-shared-open').onPress();
  expect(props.open.mock.calls).toEqual([[{ href: '/@creator' }], [{ href: '/p/shared' }]]);
});

it('places the clip at the supplied coordinates, retains its clock and opens Clips', () => {
  render({
    ...story,
    card: { x: 0.75, y: 0.5, scale: 0.5, rotation: -8 },
    sharedPost: {
      ...post,
      media: {
        id: 'clip',
        type: 'video',
        url: 'https://example.test/clip.mp4',
        durationSec: 8,
        width: 800,
        height: 400,
      },
    },
  });
  expect(StyleSheet.flatten(byId('story-shared-card').style)).toMatchObject({
    width: '50%',
    left: '50%',
    aspectRatio: 1,
    transform: [{ rotate: '-8deg' }],
  });
  const playback = tree.root.findByType(PlaybackVideoView);
  expect(playback.props.contentFit).toBe('contain');
  playback.props.onFirstFrameRender();
  mockEvents.get('timeUpdate')?.({ currentTime: 4 });
  expect(props.onReady).toHaveBeenCalled();
  expect(props.onProgress).toHaveBeenCalledWith(0.5);
  expect(JSON.stringify(tree.toJSON())).toContain('0:08');
  byId('story-shared-open').onPress();
  expect(props.open).toHaveBeenCalledWith({ href: '/clips/shared' });
});

it.each([
  { revealed: false },
  { sharedPost: { ...post, available: false } },
  {
    sharedPost: {
      ...post,
      media: {
        id: 'file',
        type: 'image' as const,
        url: 'https://example.test/no.jpg',
        withheld: 'private' as const,
      },
    },
  },
])('never draws or links to an unavailable or locked shared post', (change) => {
  render({ ...story, ...change });
  expect(tree.root.findAllByType(Image)).toHaveLength(0);
  expect(has('story-shared-card')).toBe(false);
  expect(JSON.stringify(tree.toJSON())).not.toContain(post.text);
});

it('keeps the picture loading and failure callbacks in the card', () => {
  render({
    ...story,
    background: '#112233',
    sharedPost: {
      ...post,
      media: {
        id: 'picture',
        type: 'image',
        url: 'https://example.test/img.jpg',
        alt: 'A zebra',
      },
    },
  });
  const picture = tree.root.findByType(Image).props;
  expect(picture.accessibilityLabel).toBe('A zebra');
  picture.onLoad();
  picture.onError();
  expect(props.onReady).toHaveBeenCalledTimes(1);
  expect(props.onError).toHaveBeenCalledTimes(1);
});

it('previews the card without enabling a link in the composer', () => {
  render(story, { viewer: undefined, open: undefined, separateLayers: false });
  expect(has('story-shared-card')).toBe(true);
  expect(has('story-shared-open')).toBe(false);
  expect(byId('story-shared-author').onPress).toBeUndefined();
});

it('drops the shared content and ignores a stale link on an account switch', () => {
  render(story);
  const stale = byId('story-shared-open').onPress;
  act(() => signInAs('other'));
  stale();
  expect(props.open).not.toHaveBeenCalled();
  expect(has('story-shared-card')).toBe(false);
});

it('lets only actionable layers intercept navigation and retains safe destinations', () => {
  const layer: StoryLayer = {
    id: 'link',
    kind: 'link',
    url: 'https://example.test/',
    text: 'Go',
    x: 0.4,
    y: 0.7,
    rotation: 0,
  };
  act(() => {
    tree = create(
      <StoryLayers
        {...props}
        layers={[layer, { ...layer, id: 'bad', url: 'javascript:void(0)' }]}
      />,
    );
  });
  const links = tree.root.findAll(
    (node) => node.props.accessibilityRole === 'link' && node.props.onPress,
  );
  expect(links).toHaveLength(1);
  links[0].props.onPress();
  expect(props.open).toHaveBeenCalledWith({ url: 'https://example.test/' });
});
