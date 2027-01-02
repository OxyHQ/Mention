import '@/test-support/nativeBloomMotion';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { StoryViewer } from '@oxy.so/bloom/chat-people';
import { Button } from '@oxy.so/bloom/button';
import { toast } from '@oxy.so/bloom/toast';
import { authenticatedClient } from '@/utils/api';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { Path, G } from 'react-native-svg';
import { OXY_CLOUD_URL } from '@oxy.so/core';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Image } from 'expo-image';
import type { HydratedStory, StoryLayer, StorySharedPost } from '@mention/shared-types/story';
import { emitStorySticker } from '@/lib/storyStickerEvents';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { PlaybackVideoView } from '@/components/common/PlaybackVideoView';
import { StoryThumbnail } from '../StoryThumbnail';
import { StoryLayers, StoryMedia } from '../StoryMedia';

let mockReduced = false;
jest.mock('@oxy.so/bloom/hooks', () => ({
  ...jest.requireActual('@oxy.so/bloom/hooks'),
  usePrefersReducedMotion: () => mockReduced,
}));
jest.mock('@/components/common/VideoPlayer', () => () => null);
jest.mock('@oxy.so/bloom/dialog', () => ({ Dialog: 'Dialog' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));

const api = jest.mocked(authenticatedClient);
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
} satisfies StorySharedPost;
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
  mockReduced = false;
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

it.each([
  ['creator%2Fprivate', 'Creator', '@creator%2Fprivate'],
  ['creator/private', 'Creator', 'Creator'],
  ['', '', 'author'],
])(
  'displays a shared author without linking an unsafe handle (%s)',
  (username, displayName, label) => {
    const user = { ...post.user, username, name: { displayName } };
    render({ ...story, sharedPost: { ...post, user } });
    const author = byId('story-shared-author');
    expect(author).toMatchObject({
      accessibilityLabel: label,
      accessibilityRole: 'text',
      disabled: true,
    });
    expect(author.onPress).toBeUndefined();
    byId('story-shared-open').onPress();
    expect(props.open.mock.calls).toEqual([[{ href: '/p/shared' }]]);
  },
);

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
      <BloomThemeProvider fonts={false}>
        <StoryLayers
          {...props}
          layers={[layer, { ...layer, id: 'bad', url: 'javascript:void(0)' }]}
        />
      </BloomThemeProvider>,
    );
  });
  const links = tree.root.findAll(
    (node) => node.props.accessibilityRole === 'link' && node.props.onPress,
  );
  expect(links).toHaveLength(1);
  links[0].props.onPress();
  expect(props.open).toHaveBeenCalledWith({ url: 'https://example.test/' });
});

const base = { id: 'sticker', x: 0.5, y: 0.5, rotation: 0 };
const poll: StoryLayer = {
  ...base,
  kind: 'poll',
  text: 'Choose',
  poll: { options: ['Day', 'Night'] },
};
const viewer = {
  viewer: 'reader',
  owner: 'author',
  onHold: jest.fn(),
  onStickerState: jest.fn(),
  open: jest.fn(),
};

function stickerTree(
  layer: StoryLayer,
  options: Partial<React.ComponentProps<typeof StoryLayers>> = {},
  canPost = true,
) {
  const item = { ...story, overlays: [layer] };
  return (
    <BloomThemeProvider fonts={false}>
      <PostingAccessContext.Provider value={{ canPost, appealUrl: null }}>
        <StoryLayers {...viewer} item={item} layers={item.overlays} {...options} />
      </PostingAccessContext.Provider>
    </BloomThemeProvider>
  );
}
function renderSticker(...args: Parameters<typeof stickerTree>) {
  act(() => {
    tree = create(stickerTree(...args));
  });
}
function button(id: string) {
  if (id === 'story-question') return byId(id);
  const node = tree.root
    .findAllByType(Button)
    .find((entry) => entry.props.testID === id || entry.props.children === id);
  if (!node) throw new Error(`Missing button ${id}`);
  return node.props;
}

it('votes once with a real Bloom poll and shows only the confirmed results', async () => {
  renderSticker(poll);
  const vote = tree.root.findByProps({ testID: 'story-poll-option-1', role: 'radio' }).props
    .onPress;
  const state = { counts: [1, 3], voted: 1 };
  api.post.mockResolvedValueOnce({ data: { state } } as never);
  await act(async () => {
    vote();
    vote();
  });
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(viewer.onStickerState).toHaveBeenCalledWith('sticker', state);
  expect(
    tree.root.findByProps({ testID: 'story-poll-option-1', role: 'progressbar' }).props[
      'aria-valuenow'
    ],
  ).toBe(75);
});

it('keeps votes private until the reader has voted and rolls back a rejected vote', async () => {
  renderSticker({ ...poll, state: { counts: [19, 4] } });
  const vote = tree.root.findByProps({ testID: 'story-poll-option-0', role: 'radio' }).props
    .onPress;
  expect(JSON.stringify(tree.toJSON())).not.toContain('23 votes');
  api.post.mockRejectedValueOnce(new Error('disallowed'));
  await act(async () => {
    vote();
  });
  expect(toast).toHaveBeenCalledWith('stories.actionFailed', { type: 'error' });
  expect(viewer.onStickerState).not.toHaveBeenCalled();
  expect(
    tree.root.findByProps({ testID: 'story-poll-option-0', role: 'radio' }).props.disabled,
  ).toBe(false);
});

it.each([{ owner: 'reader' }, { disabled: true }, { viewer: undefined }, { canPost: false }])(
  'does not offer voting in a read-only context %p',
  ({ canPost, ...overrides }) => {
    renderSticker(poll, overrides, canPost);
    expect(tree.root.findAllByProps({ role: 'radio' })).toHaveLength(0);
    expect(api.post).not.toHaveBeenCalled();
  },
);

it('rejects stale stickers and media when private API access has been revoked', () => {
  mockAuth.canUsePrivateApi = false;
  renderSticker(poll);
  expect(has('story-sticker-sticker')).toBe(false);
  expect(api.post).not.toHaveBeenCalled();
});

it('does not show interactive layers over locked content', () => {
  renderSticker(poll, { item: { ...story, revealed: false, overlays: [poll] } });
  expect(has('story-sticker-sticker')).toBe(false);
});

it('cancels a pending vote on a change of account, without reporting the new state', async () => {
  renderSticker(poll);
  const vote = tree.root.findByProps({ testID: 'story-poll-option-0', role: 'radio' }).props
    .onPress;
  api.post.mockResolvedValueOnce({ data: { state: { voted: 0 } } } as never);
  await act(async () => {
    vote();
    signInAs('other');
    signInAs('reader');
  });
  expect(viewer.onStickerState).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
});

it('tracks an accessible slider gesture and submits a value only on confirmation', async () => {
  renderSticker({ ...base, kind: 'slider', text: 'How much?', slider: { emoji: '🌊' } });
  const slider = byId('story-slider');
  act(() => slider.onValueChange(0));
  expect(viewer.onHold).toHaveBeenLastCalledWith(true);
  act(() => slider.onSlidingComplete(0));
  expect(viewer.onHold).toHaveBeenLastCalledWith(false);
  expect(api.post).not.toHaveBeenCalled();
  api.post.mockResolvedValueOnce({ data: { state: { value: 0, average: 0.42 } } } as never);
  await act(async () => {
    await button('common.send').onPress();
  });
  expect(api.post).toHaveBeenCalledWith(
    expect.stringMatching(/slide$/),
    { value: 0 },
    expect.anything(),
  );
  expect(byId('story-slider').disabled).toBe(true);
});

it('uses only confirmed reminder state', async () => {
  renderSticker({ ...base, kind: 'countdown', countdown: { endsAt: '2099-01-09' } });
  api.put.mockResolvedValueOnce({ data: { state: { reminded: true } } } as never);
  api.delete.mockResolvedValueOnce({ data: { state: { reminded: false } } } as never);
  await act(async () => {
    await button('stories.sticker.remind').onPress();
  });
  await act(async () => {
    await button('stories.sticker.unremind').onPress();
  });
  expect(api.delete).toHaveBeenCalledTimes(1);
});

it('keeps a previously shared answer read-only', () => {
  renderSticker({ ...base, kind: 'question', question: { answer: 'Already shared' } });
  expect(JSON.stringify(tree.toJSON())).toContain('Already shared');
  expect(has('story-question')).toBe(false);
  expect(has('story-responses')).toBe(false);
});

const question: StoryLayer = { ...base, kind: 'question', text: 'Which one?' };
const chain: StoryLayer = {
  ...base,
  kind: 'add_yours',
  text: 'Your favourite place',
  addYours: { variant: 'prompt' },
};
const response = { id: 'answer', text: 'Private words', user: post.user };

async function press(id: string) {
  await act(async () => {
    await button(id).onPress();
  });
}

it('pauses for a private answer and resumes once the server confirms it', async () => {
  renderSticker(question);
  await press('story-question');
  expect(viewer.onHold).toHaveBeenLastCalledWith(true);
  expect(button('story-sticker-send').disabled).toBe(true);
  const input = byId('story-sticker-answer');
  act(() => input.onValueChange('   '));
  expect(button('story-sticker-send').disabled).toBe(true);
  act(() => input.onValueChange('a'.repeat(input.maxLength)));
  expect(button('story-sticker-send').disabled).toBe(false);
  act(() => input.onValueChange('a'.repeat(input.maxLength + 1)));
  expect(button('story-sticker-send').disabled).toBe(true);
  act(() => byId('story-sticker-answer').onValueChange(' Which?  '));
  api.post.mockResolvedValueOnce({ data: { state: { answered: true } } } as never);
  await press('story-sticker-send');
  expect(api.post).toHaveBeenCalledWith(
    expect.stringMatching(/answers$/),
    { text: 'Which?' },
    expect.anything(),
  );
  expect(has('story-sticker-dialog')).toBe(false);
  expect(viewer.onHold).toHaveBeenLastCalledWith(false);
});

it('accepts a live answer count only on the author’s current story and session', () => {
  renderSticker(question, { owner: 'reader' });
  const event = { storyId: story.id, overlayId: question.id, state: { responders: 3 } };
  act(() => {
    emitStorySticker('author', event);
    emitStorySticker('reader', { ...event, storyId: 'other' });
    emitStorySticker('reader', { ...event, overlayId: 'other' });
    emitStorySticker('reader', event);
  });
  expect(viewer.onStickerState).toHaveBeenCalledTimes(1);
  expect(viewer.onStickerState).toHaveBeenCalledWith(question.id, { responders: 3 });
  act(() => {
    signInAs('other');
    signInAs('reader');
    emitStorySticker('reader', event);
  });
  expect(viewer.onStickerState).toHaveBeenCalledTimes(1);
  expect(api.get).not.toHaveBeenCalled();
});

it('does not expose aggregate changes to a reader visiting another author', () => {
  renderSticker(question);
  act(() =>
    emitStorySticker('reader', {
      storyId: story.id,
      overlayId: question.id,
      state: { responders: 2 },
    }),
  );
  expect(viewer.onStickerState).not.toHaveBeenCalled();
});

it('reads only on request and hides one answer after confirmation from the server', async () => {
  renderSticker(question, { owner: 'reader' });
  expect(api.get).not.toHaveBeenCalled();
  api.get.mockResolvedValueOnce({ data: { responses: [response], total: 3 } } as never);
  await press('story-responses');
  expect(byId('story-sticker-dialog').title).toBe('stories.sticker.responses · 3');
  expect(byId('story-sticker-dialog').description).toBe(question.text);
  expect(JSON.stringify(tree.toJSON())).toContain('Private words');
  expect(has('story-share-answer-answer')).toBe(false);
  api.delete.mockResolvedValueOnce({ data: undefined } as never);
  await press('story-hide-answer-answer');
  expect(byId('story-sticker-dialog').title).toBe('stories.sticker.responses · 2');
  expect(viewer.onStickerState).toHaveBeenCalledWith(question.id, { responders: 2 });
  expect(JSON.stringify(tree.toJSON())).not.toContain('Private words');
  await press('common.close');
  expect(viewer.onHold).toHaveBeenLastCalledWith(false);
});

it('keeps the same private request when a seen receipt updates the story', async () => {
  renderSticker(question, { owner: 'reader' });
  let complete!: () => void;
  api.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = () => resolve({ data: { responses: [response] } } as never);
      }),
  );
  await press('story-responses');
  act(() =>
    tree.update(
      stickerTree(question, {
        owner: 'reader',
        item: { ...story, seen: true, overlays: [question] },
      }),
    ),
  );
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(api.get.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
  await act(async () => complete());
  expect(JSON.stringify(tree.toJSON())).toContain('Private words');
});

it('lets the author retry a failed response list without reopening the story', async () => {
  renderSticker(question, { owner: 'reader' });
  api.get.mockRejectedValueOnce(new Error('Offline'));
  await press('story-responses');
  api.get.mockResolvedValueOnce({ data: { responses: [response] } } as never);
  await press('common.retry');
  expect(JSON.stringify(tree.toJSON())).toContain('Private words');
});

it('passes only the words of a question and answer to the composer', async () => {
  const compose = jest.fn(async () => {});
  renderSticker(question, { owner: 'reader', compose });
  api.get.mockResolvedValueOnce({ data: { responses: [response] } } as never);
  await press('story-responses');
  await press('story-share-answer-answer');
  expect(compose).toHaveBeenCalledWith({
    kind: 'answer',
    question: question.text,
    answer: response.text,
  });
  expect(viewer.onHold).toHaveBeenLastCalledWith(false);
});

it('links only the returned stories from a matching Add yours prompt', async () => {
  renderSticker(chain);
  expect(has('story-add-yours')).toBe(false);
  api.get.mockResolvedValueOnce({
    data: {
      prompt: { user: { id: 'author' }, storyId: 'original', overlayId: 'sticker' },
      responses: [{ story: { ...story, id: 'another' }, user: post.user }],
    },
  } as never);
  await press('story-responses');
  expect(tree.root.findByType(StoryThumbnail).props).toMatchObject({
    item: { id: 'another' },
    small: true,
  });
  byId('story-chain-author-another').onPress();
  expect(viewer.open).toHaveBeenCalledWith({ href: '/@creator' });
  byId('story-chain-another').onPress();
  expect(viewer.open).toHaveBeenCalledWith({ href: '/stories/another' });
});

it('opens the native draft only when the caller supplies an editor', async () => {
  const compose = jest.fn(async () => {});
  renderSticker(chain, { compose });
  await press('story-add-yours');
  expect(compose).toHaveBeenCalledWith({
    kind: 'add_yours',
    overlayId: 'sticker',
    prompt: chain.text,
  });
});

it('renders a reshared answer and prompt passively in an unsigned composer preview', () => {
  render(
    {
      ...story,
      kind: 'text',
      overlays: [
        { ...question, question: { answer: 'Public answer' } },
        { ...chain, id: 'second' },
      ],
    },
    { viewer: undefined, separateLayers: false },
  );
  const output = JSON.stringify(tree.toJSON());
  expect(output).toContain(question.text);
  expect(output).toContain('Public answer');
  expect(output).toContain(chain.text);
  expect(tree.root.findAllByType(Button)).toHaveLength(0);
  expect(api.get).not.toHaveBeenCalled();
});

it('preserves the authored text styles and frame-relative geometry after resizing', () => {
  renderSticker({
    ...base,
    x: 0.7,
    y: 0.3,
    rotation: 23,
    scale: 1.5,
    kind: 'text',
    text: 'Today',
    style: { font: 'strong', size: 28, color: '#FEFEFE', background: 'solid', align: 'end' },
  });
  const words = tree.root.findByType(Text);
  expect(StyleSheet.flatten(words.props.style)).toMatchObject({
    backgroundColor: '#FEFEFE',
    color: '#111111',
    fontWeight: '800',
    textTransform: 'uppercase',
    textAlign: 'right',
  });
  act(() => byId('story-layers').onLayout({ nativeEvent: { layout: { width: 240 } } }));
  const canvas = tree.root
    .findAllByType(View)
    .map((node) => StyleSheet.flatten(node.props.style))
    .find((style) => style?.top === '30%');
  expect(canvas).toMatchObject({
    top: '30%',
    transformOrigin: ['70%', '30%', 0],
    transform: [
      { translateX: 168 },
      { translateX: '-70%' },
      { translateY: 0 },
      { translateY: '-30%' },
      { rotate: '23deg' },
      { scale: 1 },
    ],
  });
});

it('layers the drawing over the whole canvas without stealing taps or darkening highlighter crossings', () => {
  const line = { color: '#BC6654', width: 0.05, points: [0, 0, 0.5, 0.25, 1, 1] };
  renderSticker({
    ...base,
    kind: 'drawing',
    drawing: {
      strokes: [
        { ...line, tool: 'pen', points: [0.5, 0.5] },
        { ...line, tool: 'highlighter' },
        { ...line, tool: 'highlighter' },
        { ...line, tool: 'neon' },
      ],
    },
  });
  expect(byId('story-drawing').pointerEvents).toBe('none');
  expect(tree.root.findAllByType(G).filter((node) => node.props.opacity === 0.5)).toHaveLength(1);
  const paths = tree.root.findAllByType(Path).map((node) => node.props);
  expect(paths[0]).toMatchObject({ d: 'M180 320h0.1', strokeWidth: 18 });
  expect(paths[1].d).toBe('M0 0Q180 160 270 400L360 640');
  expect(paths.at(-1)).toMatchObject({ stroke: 'white', strokeWidth: 18 * 0.45 });
});

it('reveals a framed print locally with a keyboard-accessible press and keeps the actual capture date', () => {
  renderSticker({
    ...base,
    kind: 'photo',
    image: 'https://example.test/photo',
    photo: { frame: 'polaroid', caption: 'The sea', takenAt: '2014-09-20T18:15:00Z' },
  });
  expect(byId('story-print').accessibilityLabel).toContain('2014');
  expect(byId('story-print').accessibilityLabel).toContain('The sea');
  expect(byId('story-print').accessibilityRole).toBe('button');
  act(() => byId('story-print').onPress());
  expect(byId('story-print').pointerEvents).toBe('none');
  expect(JSON.stringify(tree.toJSON())).not.toContain('stories.reveal');
  expect(api.post).not.toHaveBeenCalled();
});

it('shows the name of a place and the host of an unlabelled web destination', () => {
  const link: StoryLayer = { ...base, kind: 'link', url: 'https://example.test/a?b=c#d' };
  renderSticker(link, {
    layers: [link, { ...base, id: 'where', kind: 'location', location: { name: 'New Town' } }],
  });
  const links = tree.root.findAll(
    (node) => node.props.accessibilityRole === 'link' && node.props.onPress,
  );
  expect(links.map((node) => node.props.accessibilityLabel)).toEqual(['example.test', 'New Town']);
  for (const node of links) node.props.onPress();
  expect(viewer.open.mock.calls).toEqual([[{ url: link.url }], [{ href: '/search?q=New%20Town' }]]);
});

it('preserves the song, reply attribution and the author avatar without loading a track', () => {
  const music: StoryLayer = {
    ...base,
    kind: 'music',
    music: { trackId: 'one', title: 'Morning', artist: 'River', startSec: 0 },
  };
  renderSticker(music, {
    layers: [
      music,
      { ...base, id: 'reply', kind: 'reply', text: 'Sunrise?', subtitle: 'Ari' },
      { ...base, id: 'avatar', kind: 'avatar', image: 'https://example.test/avatar' },
    ],
  });
  const json = JSON.stringify(tree.toJSON());
  for (const word of ['Ari', 'Sunrise?', 'Morning', 'River']) expect(json).toContain(word);
  expect(api.get).not.toHaveBeenCalled();
});

it('suspends a catalogue sticker with the viewer and keeps external animations as stills', () => {
  const layer: StoryLayer = {
    ...base,
    kind: 'sticker',
    image: 'https://example.test/still',
    url: `${OXY_CLOUD_URL}/content/item.json`,
  };
  renderSticker(layer, { paused: true });
  expect(byId('bloom-sticker')).toMatchObject({
    paused: true,
    animation: layer.url,
    fallback: layer.image,
  });
  act(() => tree.update(stickerTree({ ...layer, url: `${OXY_CLOUD_URL}.example.test/item.json` })));
  expect(byId('bloom-sticker').animation).toBeUndefined();
});

it('uses only a silent GIF player and keeps the poster when motion is reduced', async () => {
  const layer: StoryLayer = {
    ...base,
    kind: 'gif',
    image: 'https://example.test/still',
    videoUrl: 'https://example.test/loop',
  };
  await act(async () => {
    renderSticker(layer);
  });
  expect(tree.root.findByProps({ src: layer.videoUrl }).props).toMatchObject({
    gif: true,
    concealed: false,
  });
  act(() => tree.update(stickerTree(layer, { paused: true })));
  expect(tree.root.findByProps({ src: layer.videoUrl }).props.concealed).toBe(true);
  mockReduced = true;
  act(() => tree.update(stickerTree(layer)));
  expect(tree.root.findAllByProps({ src: layer.videoUrl })).toHaveLength(0);
  expect(tree.root.findByType(Image).props.source).toEqual({ uri: layer.image });
});

it('sends a reaction through the active story only and drops stale presses', async () => {
  const onReact = jest.fn();
  renderSticker({ ...base, kind: 'emoji', text: '🌻' }, { onReact });
  const stale = button('story-react').onPress;
  await press('story-react');
  expect(onReact).toHaveBeenCalledWith('🌻');
  act(() => signInAs('other'));
  await stale();
  expect(onReact).toHaveBeenCalledTimes(1);
});

it('keeps an emoji passive when posting is unavailable', () => {
  const onReact = jest.fn();
  renderSticker({ ...base, kind: 'emoji', text: '🌻' }, { onReact }, false);
  expect(has('story-react')).toBe(false);
  expect(JSON.stringify(tree.toJSON())).toContain('🌻');
});

it('activates a guarded link exactly once on Enter and ignores it after switching accounts', () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'web');
  try {
    render(story);
    const keyDown = byId('story-shared-open').onKeyDown;
    const preventDefault = jest.fn();
    for (const nativeEvent of [
      { key: 'Tab' },
      { key: 'Enter', repeat: true },
      { key: 'Enter', isComposing: true },
      { key: 'Enter' },
    ]) {
      keyDown({ nativeEvent, preventDefault });
    }
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(props.open).toHaveBeenCalledWith({ href: '/p/shared' });
    act(() => signInAs('other'));
    keyDown({ nativeEvent: { key: 'Enter' }, preventDefault });
    expect(props.open).toHaveBeenCalledTimes(1);
  } finally {
    platform.restore();
  }
});

it('keeps a usable voting target in a short viewport without overriding the authored size', () => {
  renderSticker(poll);
  const measuredScale = (width: number) => {
    act(() => byId('story-layers').onLayout({ nativeEvent: { layout: { width } } }));
    const position = tree.root
      .findAllByType(View)
      .map((node) => StyleSheet.flatten(node.props.style))
      .find((style) => style?.top === '50%');
    return position?.transform?.at(-1)?.scale;
  };
  expect(measuredScale(211)).toBe(0.75);
  expect(measuredScale(120)).toBe(0.5);
  expect(measuredScale(360)).toBe(1);
  act(() => tree.update(stickerTree({ ...poll, scale: 1.2 })));
  expect(measuredScale(211)).toBeCloseTo(0.9);
});

function measureLink(
  frame: { width: number; height: number },
  label: { width: number; height: number },
) {
  const position = () =>
    tree.root
      .findByProps({ testID: 'story-layers' })
      .find(
        (node) =>
          node.type === View &&
          !!node.props.onLayout &&
          !!StyleSheet.flatten(node.props.style)?.transform,
      );
  act(() => {
    byId('story-layers').onLayout({ nativeEvent: { layout: frame } });
    position().props.onLayout({ nativeEvent: { layout: label } });
  });
  const [x, y, angle, scale] = StyleSheet.flatten(position().props.style).transform;
  return {
    centerX:
      x.translateX +
      (byId('story-layers').dir === 'rtl' ? frame.width - label.width / 2 : label.width / 2),
    centerY: y.translateY + label.height / 2,
    rotation: angle.rotate,
    scale: scale.scale,
  };
}

it('fits an enlarged rotated link after resize and preserves the authored anchor when it fits', () => {
  const link: StoryLayer = {
    ...base,
    kind: 'link',
    url: 'https://example.test/',
    y: 1,
    scale: 5,
    rotation: 90,
  };
  renderSticker(link);
  const label = { width: 142, height: 38 };
  const small = measureLink({ width: 180, height: 322 }, label);
  expect(small.centerX).toBeCloseTo(90);
  expect(small.centerY).toBeCloseTo(161);
  expect(small.rotation).toBe('90deg');
  expect(small.scale * label.width).toBeCloseTo(322);
  act(() => tree.update(stickerTree({ ...link, rotation: 0, scale: 1, y: 0.8 })));
  const portrait = measureLink({ width: 360, height: 640 }, { ...label, height: 60 });
  expect(portrait).toEqual({
    centerX: 180,
    centerY: (640 - 60) * 0.8 + 30,
    rotation: '0deg',
    scale: 1,
  });
});

it('aligns the trailing edge in an RTL web viewer without changing the destination', () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'web');
  const rtl = jest.spyOn(jest.requireMock('@oxy.so/bloom/hooks'), 'useIsRtl').mockReturnValue(true);
  try {
    const url = 'https://example.test/';
    renderSticker({ ...base, kind: 'link', url, x: 1 });
    const label = { width: 140, height: 40 };
    const position = measureLink({ width: 360, height: 640 }, label);
    expect(byId('story-layers').dir).toBe('rtl');
    expect(position.centerX).toBe(label.width / 2);
    tree.root
      .find((node) => node.props.accessibilityRole === 'link' && !!node.props.onPress)
      .props.onPress();
    expect(viewer.open).toHaveBeenCalledWith({ url });
  } finally {
    rtl.mockRestore();
    platform.restore();
  }
});

function renderViewer(layer: StoryLayer) {
  const onNext = jest.fn();
  const onPrevious = jest.fn();
  const onClose = jest.fn();
  const item = { ...story, overlays: [layer] };
  act(() => {
    tree = create(
      <BloomThemeProvider fonts={false}>
        <SafeAreaInsetsContext.Provider value={{ top: 24, left: 0, right: 0, bottom: 16 }}>
          <StoryViewer
            testID="fixture"
            name="Author"
            time="2 h"
            index={0}
            stories={[{ id: item.id }]}
            progress={0.3}
            onPrevious={onPrevious}
            onNext={onNext}
            onClose={onClose}
            overlay={
              <>
                <StoryMedia {...props} item={item} />
                <StoryLayers {...viewer} item={item} layers={item.overlays} />
              </>
            }
          />
        </SafeAreaInsetsContext.Provider>
      </BloomThemeProvider>,
    );
  });
  return { onNext, onPrevious, onClose };
}

it.each([0, 0.86])(
  'keeps a link at y=%s clear of a changing Bloom header and reply composer',
  (y) => {
    renderViewer({ ...base, kind: 'link', url: 'https://example.test/', y, rotation: 23 });
    const label = { width: 142, height: 38 };
    const radians = (23 * Math.PI) / 180;
    const height = label.width * Math.sin(radians) + label.height * Math.cos(radians);
    const frame = { width: 181, height: 322 };
    for (const [top, bottom] of [
      [83, 58],
      [100, 102],
    ]) {
      act(() => {
        byId('fixture-free-area').onLayout({ nativeEvent: { layout: { y: top } } });
        byId('fixture-composer-scroll').onLayout({ nativeEvent: { layout: { height: bottom } } });
      });
      const position = measureLink(frame, label);
      const edge = (height * position.scale) / 2;
      expect(y === 0 ? position.centerY - edge : position.centerY + edge).toBeCloseTo(
        y === 0 ? top : frame.height - bottom,
      );
    }
    act(() =>
      byId('fixture-composer-scroll').onLayout({
        nativeEvent: { layout: { height: frame.height } },
      }),
    );
    expect(tree.root.findAllByProps({ accessibilityLabel: 'example.test' })).toHaveLength(0);
  },
);

it('mounts interactive layers between Bloom navigation and its controls without advancing the story', async () => {
  const { onNext, onPrevious, onClose } = renderViewer(poll);
  const ordered = [
    ...new Set(tree.root.findAll((node) => !!node.props.testID).map((node) => node.props.testID)),
  ];
  expect(ordered.indexOf('fixture-next')).toBeGreaterThanOrEqual(0);
  expect(ordered.indexOf('story-shared-open')).toBeGreaterThan(ordered.indexOf('fixture-next'));
  expect(ordered.indexOf('story-layers')).toBeGreaterThan(ordered.indexOf('story-shared-open'));
  expect(ordered.indexOf('fixture-header')).toBeGreaterThan(ordered.indexOf('story-layers'));
  expect(byId('fixture-overlay').pointerEvents).toBe('box-none');
  expect(byId('story-layers').pointerEvents).toBe('box-none');
  api.post.mockResolvedValueOnce({ data: { state: { voted: 0, counts: [1, 0] } } } as never);
  await act(async () => {
    tree.root.findByProps({ testID: 'story-poll-option-0', role: 'radio' }).props.onPress();
  });
  byId('story-shared-open').onPress();
  expect(viewer.onStickerState).toHaveBeenCalledTimes(1);
  expect(props.open).toHaveBeenCalledWith({ href: '/p/shared' });
  expect(onNext).not.toHaveBeenCalled();
  expect(onPrevious).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  byId('fixture-next').onPress();
  byId('fixture-previous').onPress();
  await press('fixture-close');
  expect(onNext).toHaveBeenCalledTimes(1);
  expect(onPrevious).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it.each([
  { kind: 'mention' as const, text: '@river', label: '@river', href: '/@river' },
  {
    kind: 'mention' as const,
    text: 'name@remote.test',
    label: '@name@remote.test',
    href: '/@name@remote.test',
  },
  { kind: 'hashtag' as const, text: '#Blue', label: '#Blue', href: '/hashtag/Blue' },
  { kind: 'hashtag' as const, text: '東京', label: '#東京', href: '/hashtag/%E6%9D%B1%E4%BA%AC' },
])('opens $label once as a reader and ignores stale link events', ({ kind, text, label, href }) => {
  renderSticker({ ...base, kind, text });
  const link = tree.root.find(
    (node) => node.props.accessibilityRole === 'link' && node.props.accessibilityLabel === label,
  );
  const press = link.props.onPress;
  press();
  expect(viewer.open).toHaveBeenCalledWith({ href });
  act(() => signInAs('other'));
  press();
  expect(viewer.open).toHaveBeenCalledTimes(1);
});

it('keeps destinations passive in an editor or guest preview', () => {
  renderSticker({ ...base, kind: 'mention', text: '@river' }, { viewer: undefined });
  expect(JSON.stringify(tree.toJSON())).toContain('@river');
  expect(
    tree.root.findAll((node) => node.props.accessibilityRole === 'link' && !!node.props.onPress),
  ).toHaveLength(0);
});

it('mounts only the reveal hint while locked and creates a fresh voting session after the server unlocks it', async () => {
  const onReveal = jest.fn();
  const prompt: StoryLayer = { ...base, id: 'hint', kind: 'reveal', text: 'Guess what?' };
  const layers = [
    prompt,
    poll,
    { ...base, id: 'sensitive', kind: 'mention' as const, text: '@secret' },
  ];
  renderSticker(prompt, {
    layers,
    onReveal,
    item: { ...story, overlays: layers, revealed: false },
  });
  expect(JSON.stringify(tree.toJSON())).toContain('Guess what?');
  expect(JSON.stringify(tree.toJSON())).not.toContain('@secret');
  expect(has('story-poll')).toBe(false);
  act(() => byId('story-reveal').onPress());
  expect(onReveal).toHaveBeenCalledTimes(1);
  expect(api.post).not.toHaveBeenCalled();
  act(() =>
    tree.update(
      stickerTree(prompt, {
        layers,
        onReveal,
        item: { ...story, overlays: layers, revealed: true },
      }),
    ),
  );
  expect(has('story-reveal')).toBe(false);
  expect(JSON.stringify(tree.toJSON())).not.toContain('Guess what?');
  api.post.mockResolvedValueOnce({ data: { state: { voted: 0, counts: [1, 0] } } } as never);
  await act(async () =>
    tree.root.findByProps({ testID: 'story-poll-option-0', role: 'radio' }).props.onPress(),
  );
  expect(api.post).toHaveBeenCalledWith(
    expect.stringMatching(/vote$/),
    { option: 0 },
    expect.anything(),
  );
});
