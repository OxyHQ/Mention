import TestRenderer, { act } from 'react-test-renderer';
import { Button } from '@oxy.so/bloom/button';
import { useDialogHeader } from '@oxy.so/bloom/dialog';
import { Textarea } from '@oxy.so/bloom/textarea';
import { toast } from '@oxy.so/bloom/toast';
import { launchImageLibraryAsync } from 'expo-image-picker';
import type { HydratedPost } from '@mention/shared-types/post';
import { CameraCapture } from '@/components/Camera/CameraCapture';
import { PostingRestricted } from '@/components/Trust/PostingRestricted';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { confirmDialog } from '@/utils/alerts';
import StoryComposer from '../StoryComposer';
import CloseFriends from '../CloseFriends';
import { StoryStickerCanvas } from '../StoryStickerCanvas';
import StoryStickerTray from '../StoryStickerTray';
import { StoryMedia, type StoryStickerDraft } from '../StoryMedia';

const mockUpload = jest.fn();
const mockInvalidate = jest.fn();
const mockSetQueryData = jest.fn();
let mockEpoch = 1;
let mockSignedIn = true;
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'me' },
    canUsePrivateApi: mockSignedIn,
    oxyServices: { http: { getSessionEpoch: () => mockEpoch } },
  }),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate, setQueryData: mockSetQueryData }),
}));
jest.mock('@oxy.so/bloom/hooks', () => ({ useAppForeground: () => true }));
jest.mock('@oxy.so/bloom/theme', () => ({
  BloomColorScope: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/typography', () => ({ Text: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/dialog', () => ({ useDialogHeader: jest.fn() }));
jest.mock('@oxy.so/bloom/textarea', () => ({ Textarea: () => null }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/bloom/icons/OxyCamera', () => ({ OxyCamera: () => null }));
jest.mock('@oxy.so/bloom/icons/OxyImage', () => ({ OxyImage: () => null }));
jest.mock('@oxy.so/bloom/icons/OxyClose', () => ({ OxyClose: () => null }));
jest.mock('@oxy.so/bloom/icons/RiPaletteLine', () => ({ RiPaletteLine: () => null }));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('@/components/Camera/CameraCapture', () => ({ CameraCapture: () => null }));
jest.mock('@/components/Camera/useCaptureUpload', () => ({
  useCaptureUpload: () => ({ upload: mockUpload, reset: jest.fn() }),
}));
jest.mock('@/components/Trust/PostingRestricted', () => ({ PostingRestricted: () => null }));
jest.mock('@/utils/api', () => ({ authenticatedClient: { post: jest.fn() } }));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));
jest.mock('../StoryMedia', () => ({ StoryMedia: () => null }));
jest.mock('../StoryStickerCanvas', () => ({ StoryStickerCanvas: () => null }));
jest.mock('../StoryStickerTray', () => () => null);
jest.mock('../CloseFriends', () => () => null);
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));

const request = authenticatedClient.post as jest.Mock;
const picker = launchImageLibraryAsync as jest.Mock;
const close = jest.fn();
let controller: AbortController;
let tree: TestRenderer.ReactTestRenderer;
function render(post?: HydratedPost, canPost = true, sticker?: StoryStickerDraft) {
  act(() => {
    tree = TestRenderer.create(
      <PostingAccessContext.Provider value={{ canPost, appealUrl: null }}>
        <StoryComposer
          viewer="me"
          signal={controller.signal}
          onClose={close}
          post={post}
          sticker={sticker}
        />
      </PostingAccessContext.Provider>,
    );
  });
}
function button(id: string) {
  const match = tree.root
    .findAllByType(Button)
    .find((node) => node.props.testID === id || node.props.accessibilityLabel === id);
  if (!match) throw new Error(`Missing button ${id}`);
  return match.props;
}
function type(words: string) {
  act(() => tree.root.findByType(Textarea).props.onValueChange(words));
}
function header() {
  return jest.mocked(useDialogHeader).mock.calls.at(-1)?.[0];
}
async function back() {
  const action = header()?.onBack;
  if (!action) throw new Error('Expected the story editor to own Back');
  await act(async () => {
    await action();
  });
}
async function press(id: string) {
  await act(async () => {
    await button(id).onPress();
  });
}
function takePhoto() {
  act(() => button('stories.create.camera').onPress());
  act(() =>
    tree.root.findByType(CameraCapture).props.onCaptured({
      kind: 'image',
      uri: 'file:///photo.jpg',
      mimeType: 'image/jpeg',
    }),
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  signInAs('me');
  controller = new AbortController();
  mockSignedIn = true;
  mockEpoch = 1;
  mockUpload.mockResolvedValue({ media: { id: 'media-id' } });
  request.mockResolvedValue({ data: { story: { id: 'created' } } });
});
afterEach(() => {
  act(() => tree.unmount());
  signOutForTests();
});

it('previews words, locks both audiences on the first tap and refreshes only the reader’s tray and profile', async () => {
  render();
  expect(button('story-share').disabled).toBe(true);
  type('   ');
  await press('story-share');
  expect(request).not.toHaveBeenCalled();
  type('  Hola  ');
  await press('stories.create.ground');
  expect(tree.root.findByType(StoryMedia).props.item).toMatchObject({
    text: 'Hola',
    background: '#0ea5e9',
  });
  await act(async () => {
    const first = button('story-share').onPress();
    await button('story-close-friends').onPress();
    await first;
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    '/stories',
    {
      kind: 'text',
      text: 'Hola',
      background: '#0ea5e9',
      backgroundEnd: '#6d28d9',
      audience: 'everyone',
    },
    { signal: controller.signal },
  );
  expect(mockUpload).not.toHaveBeenCalled();
  expect(mockInvalidate).toHaveBeenCalledWith({
    queryKey: viewerQueryKeys.storyTray('me'),
    exact: true,
  });
  expect(mockInvalidate).toHaveBeenCalledWith({
    queryKey: viewerQueryKeys.profileStories('me', 'me'),
    exact: true,
  });
  expect(mockInvalidate).toHaveBeenCalledTimes(2);
  expect(mockSetQueryData).toHaveBeenCalledTimes(1);
  const [key, markAuthor] = mockSetQueryData.mock.calls[0];
  expect(key).toEqual(viewerQueryKeys.appearanceForUser('me', 'me'));
  expect(markAuthor({ highlightsCount: 0 })).toEqual({ highlightsCount: 0, hasStories: true });
  expect(markAuthor(undefined)).toBeUndefined();
  expect(markAuthor(null)).toBeUndefined();
  expect(close).toHaveBeenCalledTimes(1);
  expect(button('story-share').disabled).toBe(true);
});

it('keeps gallery movies local until sharing, converts milliseconds, and never posts a local URI', async () => {
  picker.mockResolvedValue({
    canceled: false,
    assets: [
      {
        uri: 'file:///clip.mov',
        type: 'video',
        mimeType: 'video/quicktime',
        width: 640,
        height: 480,
        duration: 5250,
      },
    ],
  });
  render();
  await press('stories.create.gallery');
  expect(tree.root.findByType(StoryMedia).props.item).toMatchObject({
    kind: 'video',
    url: 'file:///clip.mov',
  });
  expect(mockUpload).not.toHaveBeenCalled();
  type('Our day');
  await press('story-close-friends');
  expect(mockUpload).toHaveBeenCalledWith(
    expect.objectContaining({ uri: 'file:///clip.mov', mimeType: 'video/quicktime' }),
  );
  expect(request).toHaveBeenCalledWith(
    '/stories',
    {
      kind: 'video',
      mediaId: 'media-id',
      fit: 'contain',
      width: 640,
      height: 480,
      duration: 5.25,
      text: 'Our day',
      audience: 'close_friends',
    },
    { signal: controller.signal },
  );
});

it('posts a camera capture only with its Oxy id and allows a manual retry of a failed upload', async () => {
  render();
  takePhoto();
  mockUpload.mockResolvedValueOnce(null);
  await press('story-share');
  expect(request).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(button('story-share').disabled).toBe(false);
  await press('story-share');
  expect(request.mock.calls[0][1]).toEqual({
    kind: 'image',
    mediaId: 'media-id',
    fit: 'cover',
    audience: 'everyone',
  });
});

it('references the public post id without copying text or file URLs into a new audience', async () => {
  render({
    id: 'public-post',
    content: { text: 'Public words' },
    metadata: { visibility: 'public' },
  } as HydratedPost);
  expect(tree.root.findAllByType(Textarea)).toHaveLength(0);
  expect(tree.root.findByType(StoryMedia).props.item.sharedPost.text).toBe('Public words');
  await press('story-close-friends');
  expect(request.mock.calls[0][1]).toEqual({
    kind: 'post',
    sharedPostId: 'public-post',
    audience: 'close_friends',
    background: '#6d28d9',
    backgroundEnd: '#db2777',
  });
  expect(mockUpload).not.toHaveBeenCalled();
});

it.each(['switch', 're-auth', 'cancel'])(
  'stops between upload and publication on %s',
  async (mode) => {
    render();
    takePhoto();
    mockUpload.mockImplementationOnce(async () => {
      if (mode === 'switch') signInAs('other');
      if (mode === 're-auth') mockEpoch++;
      if (mode === 'cancel') controller.abort();
      return { media: { id: 'another' } };
    });
    await press('story-share');
    expect(request).not.toHaveBeenCalled();
    expect(mockInvalidate).not.toHaveBeenCalled();
    expect(mockSetQueryData).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  },
);

it('keeps an unconfirmed story editable with no background retry and confirms before discard', async () => {
  request.mockRejectedValueOnce(new Error('unconfirmed'));
  render();
  type('draft');
  await press('story-share');
  expect(toast).toHaveBeenCalledWith('stories.create.failed', { type: 'error' });
  expect(request).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  expect(tree.root.findByType(Textarea).props.value).toBe('draft');
  jest.mocked(confirmDialog).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await back();
  expect(close).not.toHaveBeenCalled();
  await back();
  expect(close).toHaveBeenCalledTimes(1);
});

it('uses one header Back for the nested camera and keeps the draft when returning', async () => {
  render();
  type('draft');
  await press('stories.create.camera');
  expect(header()).toMatchObject({ title: 'stories.create.camera', showClose: false });
  expect(tree.root.findByType(CameraCapture).props.showClose).toBe(false);
  await back();
  expect(tree.root.findAllByType(CameraCapture)).toHaveLength(0);
  expect(header()).toMatchObject({ title: 'stories.create.title', showClose: false });
  expect(tree.root.findByType(Textarea).props.value).toBe('draft');
  expect(confirmDialog).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it('keeps Back disabled during upload and restores it after failure', async () => {
  render();
  takePhoto();
  let finish!: () => void;
  mockUpload.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  let sharing!: Promise<void>;
  act(() => {
    sharing = button('story-share').onPress();
  });
  expect(header()?.showClose).toBe(false);
  expect(header()?.onBack).toBeUndefined();
  await act(async () => {
    finish();
    await sharing;
  });
  expect(header()?.onBack).toEqual(expect.any(Function));
  expect(request).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it.each(['restricted', 'signedOut'])('has no publication controls when %s', (mode) => {
  mockSignedIn = mode !== 'signedOut';
  render(undefined, mode !== 'restricted');
  expect(tree.root.findAllByType(PostingRestricted)).toHaveLength(mode === 'restricted' ? 1 : 0);
  expect(tree.root.findAllByType(Button).map((node) => node.props.testID)).not.toContain(
    'story-share',
  );
  expect(request).not.toHaveBeenCalled();
});

const prompt = { kind: 'add_yours', overlayId: 'prompt-id', prompt: 'Your view' } as const;
const sharedAnswer = { kind: 'answer', question: 'Where?', answer: 'Here' } as const;

it('keeps the prompt local and requires an actual contribution before sharing a chain response', async () => {
  render(undefined, true, prompt);
  expect(tree.root.findByProps({ testID: 'story-prompt' }).props.children).toBe('Your view');
  expect(button('story-share').disabled).toBe(true);
  await press('story-share');
  expect(request).not.toHaveBeenCalled();
  type('Sunrise');
  await press('story-close-friends');
  expect(request.mock.calls[0][1]).toEqual({
    kind: 'text',
    text: 'Sunrise',
    background: '#6d28d9',
    backgroundEnd: '#db2777',
    audience: 'close_friends',
    respondsTo: { overlayId: 'prompt-id' },
  });
});

it('publishes a standalone answer sticker without the responder or a text placeholder', async () => {
  const privateRow = {
    ...sharedAnswer,
    id: 'private-id',
    user: { id: 'private-user', username: 'private-name' },
  };
  render(undefined, true, privateRow);
  const preview = tree.root.findByType(StoryMedia).props.item;
  expect(preview.text).toBeUndefined();
  expect(preview.overlays).toEqual([
    {
      id: 'answer',
      rotation: 0,
      kind: 'question',
      x: 0.5,
      y: 0.45,
      text: 'Where?',
      question: { answer: 'Here' },
    },
  ]);
  expect(button('story-share').disabled).toBe(false);
  await press('story-share');
  expect(request.mock.calls[0][1]).toEqual({
    kind: 'text',
    audience: 'everyone',
    background: '#6d28d9',
    backgroundEnd: '#db2777',
    overlays: [{ kind: 'question', x: 0.5, y: 0.45, text: 'Where?', question: { answer: 'Here' } }],
  });
  expect(mockUpload).not.toHaveBeenCalled();
});

it.each([prompt, sharedAnswer])(
  'carries a $kind draft through the camera without copying private data',
  async (seed) => {
    render(undefined, true, seed);
    takePhoto();
    type('An afternoon');
    await press('story-close-friends');
    expect(request.mock.calls[0][1]).toEqual({
      kind: 'image',
      mediaId: 'media-id',
      fit: 'cover',
      audience: 'close_friends',
      text: 'An afternoon',
      ...(seed.kind === 'add_yours'
        ? { respondsTo: { overlayId: 'prompt-id' } }
        : {
            overlays: [
              { kind: 'question', x: 0.5, y: 0.45, text: 'Where?', question: { answer: 'Here' } },
            ],
          }),
    });
  },
);

it.each([prompt, sharedAnswer])(
  'can close an untouched $kind editor without an upload or publication',
  async (seed) => {
    render(undefined, true, seed);
    await back();
    expect(close).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockInvalidate).not.toHaveBeenCalled();
  },
);

it('keeps invalid or empty answer content from creating a new question or starting a media upload', async () => {
  render(undefined, true, { ...sharedAnswer, answer: ' ' });
  takePhoto();
  expect(button('story-share').disabled).toBe(true);
  await press('story-share');
  expect(mockUpload).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

const tray = () => tree.root.findByType(StoryStickerTray).props;
const canvas = () => tree.root.findByType(StoryStickerCanvas).props;
const tag = { kind: 'hashtag', text: 'daylight' } as const;

it('opens a nested sticker form, handles Back at each level and discards no changes silently', async () => {
  render();
  await press('story-add-sticker');
  act(() => tray().onPage('mention'));
  expect(header()?.title).toBe('stories.create.sticker.mention');
  await back();
  expect(tray().page).toBe('chips');
  await back();
  expect(tree.root.findAllByType(StoryStickerTray)).toHaveLength(0);
  expect(close).not.toHaveBeenCalled();
  await press('story-add-sticker');
  act(() => tray().onAdd(tag));
  expect(button('story-share').disabled).toBe(false);
  expect(tree.root.findByType(StoryMedia).props.item.text).toBe('');
  jest.mocked(confirmDialog).mockResolvedValueOnce(false);
  await back();
  expect(confirmDialog).toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  act(() => canvas().onPlace('hashtag-0', { x: 0.2, y: 0.3, scale: 1.5, rotation: -15 }));
  await press('story-close-friends');
  expect(request.mock.calls[0][1]).toMatchObject({
    kind: 'text',
    audience: 'close_friends',
    overlays: [{ ...tag, x: 0.2, y: 0.3, scale: 1.5, rotation: 345 }],
  });
  expect(request.mock.calls[0][1].text).toBeUndefined();
});

it('keeps a sticker on a shared public post and removes the selected layer only', async () => {
  const post = { id: 'p', metadata: { visibility: 'public' }, content: {} } as HydratedPost;
  render(post);
  await press('story-add-sticker');
  act(() => tray().onAdd(tag));
  await press('story-add-sticker');
  act(() => tray().onAdd({ kind: 'mention', mentionedUserId: 'author', text: '@author' }));
  act(() => canvas().onSelect(canvas().layers[0]));
  expect(canvas().layers.map((layer: { id: string }) => layer.id)).toEqual([
    'mention-1',
    'hashtag-0',
  ]);
  await press('story-remove-sticker');
  await press('story-share');
  expect(request.mock.calls[0][1]).toMatchObject({
    kind: 'post',
    sharedPostId: 'p',
    overlays: [{ kind: 'mention', mentionedUserId: 'author', text: '@author' }],
  });
});

const capture = { kind: 'image', mimeType: 'image/png', uri: 'file:///original.png' };
const photo = {
  kind: 'photo',
  capture,
  image: capture.uri,
  photo: { frame: 'polaroid', caption: 'Sunrise' },
};

it('uploads each local photo privately only on publish and reuses a confirmed id on retry', async () => {
  render();
  await press('story-add-sticker');
  await act(async () => tray().choose(async () => photo));
  expect(mockUpload).not.toHaveBeenCalled();
  expect(canvas().layers[0].image).toBe(capture.uri);
  request.mockRejectedValueOnce(new Error('offline'));
  await press('story-share');
  await press('story-share');
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[1][1].overlays).toEqual([
    { kind: 'photo', mediaId: 'media-id', photo: photo.photo, scale: 0.8, x: 0.5, y: 0.5 },
  ]);
  expect(JSON.stringify(request.mock.calls)).not.toContain('original.png');
});

it('drops an album result and prevents a second selection if the sheet retires', async () => {
  render();
  await press('story-add-sticker');
  const selection = jest.fn(async () => {
    controller.abort();
    return photo;
  });
  const choose = tray().choose;
  await act(async () => Promise.all([choose(selection), choose(selection)]).then(() => {}));
  expect(selection).toHaveBeenCalledTimes(1);
  expect(tree.root.findAllByType(StoryStickerCanvas)).toHaveLength(0);
  expect(mockUpload).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it('stops a set of sticker uploads at the first session change', async () => {
  render();
  for (const uri of ['file:///first', 'file:///second']) {
    await press('story-add-sticker');
    act(() => tray().onAdd({ ...photo, capture: { ...capture, uri } }));
  }
  mockUpload.mockImplementationOnce(async () => {
    mockEpoch++;
    return { media: { id: 'first' } };
  });
  await press('story-share');
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
});

it('edits the audience without publishing or losing the draft, with Back held during a change', async () => {
  render();
  type('Friends only');
  const share = button('story-close-friends').onPress;
  await press('story-edit-close-friends');
  const list = tree.root.findByType(CloseFriends);
  expect(list.props.owner).toBe('me');
  expect(list.props.signal).toBe(controller.signal);
  expect(header()?.title).toBe('stories.create.closeFriendsShort');
  expect(tree.root.findAllByType(StoryMedia)).toHaveLength(0);
  act(() => list.props.onSaving(true));
  expect(header()?.onBack).toBeUndefined();
  await act(async () => share());
  expect(request).not.toHaveBeenCalled();
  act(() => list.props.onSaving(false));
  await back();
  expect(close).not.toHaveBeenCalled();
  expect(confirmDialog).not.toHaveBeenCalled();
  expect(tree.root.findByType(Textarea).props.value).toBe('Friends only');
  await press('story-close-friends');
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    '/stories',
    expect.objectContaining({ text: 'Friends only', audience: 'close_friends' }),
    { signal: controller.signal },
  );
});
