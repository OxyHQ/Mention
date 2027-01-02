import '@/test-support/nativeBloomMotion';
import TestRenderer, { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import { createAudioPlayer } from 'expo-audio';
import { playbackSession } from '@/lib/playbackSession';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  HydratedStory,
  StoryHighlightResponse,
  StoryTrayUser,
} from '@mention/shared-types/story';
import { StoryViewer } from '@oxy.so/bloom/chat-people';
import { toast } from '@oxy.so/bloom/toast';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { openExternalLink } from '@/utils/openExternalLink';
import { ownStoryActions } from '../highlightActions';
import { showStoryMenu, showStoryViewers } from '../storyMenus';
import { StoryLayers, StoryMedia } from '../StoryMedia';
import StoryDialog from '../StoryDialog';

const mockAuth = { user: { id: 'self' }, canUsePrivateApi: true };
const mockPush = jest.fn();
const mockFromSticker = jest.fn();
let mockNative = true;
jest.mock('../storyCreation', () => ({
  get storyCreation() {
    return mockNative ? { fromSticker: mockFromSticker } : null;
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
let mockFocused = true;
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => ({ push: mockPush }),
  useIsFocused: () => mockFocused,
}));
jest.mock('expo-audio', () => ({ createAudioPlayer: jest.fn() }));
jest.mock('@/utils/openExternalLink', () => ({ openExternalLink: jest.fn() }));
jest.mock('../highlightActions', () => ({ ownStoryActions: jest.fn() }));
jest.mock('../storyMenus', () => ({ showStoryMenu: jest.fn(), showStoryViewers: jest.fn() }));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn(), delete: jest.fn() },
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('../StoryMedia', () => ({ StoryMedia: () => null, StoryLayers: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/hooks', () => ({ useAppForeground: () => true }));
jest.mock('@oxy.so/bloom/locale', () => ({
  useBloomLocale: () => 'en',
  formatRelativeTime: () => 'Yesterday',
}));
jest.mock('@oxy.so/bloom/chat-people', () => ({
  StoryPresentation: ({
    children,
    onTurn,
    onClose,
  }: import('@oxy.so/bloom/chat-people').StoryPresentationProps) =>
    children({ paused: false, turn: onTurn, close: onClose }),
  StoryViewer: ({
    overlay,
    accessory,
  }: {
    overlay: React.ReactNode;
    accessory: React.ReactNode;
  }) => (
    <>
      {overlay}
      {accessory}
    </>
  ),
}));

const select = jest.fn();
const viewer = () => root.root.findByType(StoryViewer).props;
const media = () => viewer().stories[0].media.props;
const actions = jest.mocked(ownStoryActions);
const api = jest.mocked(authenticatedClient);
const tray = viewerQueryKeys.storyTray('self');
const originalPlatform = Platform.OS;
const other = { own: false, author: 'other' };
let root: TestRenderer.ReactTestRenderer;
let client: QueryClient;

function mount({
  author = 'self',
  canPost = true,
  own = true,
  highlight = false,
  archive = false,
  revealed = true,
  prompt = false,
  music = false,
  movie = false,
  liked = false,
  expired = false,
  post = false,
} = {}) {
  const item = {
    id: 'entry',
    kind: post ? 'post' : movie ? 'video' : 'text',
    url: movie ? 'https://media.example/movie.mp4' : undefined,
    music: music
      ? { title: 'Example', artist: 'Artist', previewUrl: 'https://sample.example/preview' }
      : undefined,
    sharedPost: post ? { available: true, id: 'shared', text: 'Shared post' } : undefined,
    text: 'Story',
    createdAt: '2026-01-02',
    expiresAt: new Date(Date.now() + (expired ? -1 : 1) * 86400000).toISOString(),
    viewerCount: own ? 7 : undefined,
    liked,
    overlays: [
      { id: 'layer', kind: 'poll' },
      { id: 'prompt', kind: 'add_yours', text: 'Favourite view' },
      { id: 'question', kind: 'question', text: 'Where?' },
      { id: 'emoji', kind: 'emoji', text: '😎' },
      ...(prompt ? [{ id: 'prompt-only', kind: 'reveal', text: 'Guess!' }] : []),
    ],
    revealed,
  } as HydratedStory;
  const group = {
    isOwn: own,
    user: { id: highlight ? 'featured' : author },
    items: [item],
  } as StoryTrayUser;
  client.setQueryData(tray, [group]);
  const detail = highlight
    ? ({ isOwn: own, user: { id: author }, items: [item] } as StoryHighlightResponse)
    : undefined;
  const render = () => (
    <QueryClientProvider client={client}>
      <PostingAccessContext.Provider value={{ canPost, appealUrl: null }}>
        <StoryDialog
          position={{ group, index: 0, item, previous: null, next: null }}
          select={select}
          highlight={detail}
          archive={archive}
        />
      </PostingAccessContext.Provider>
    </QueryClientProvider>
  );
  act(() => {
    root = TestRenderer.create(render());
  });
  return () => act(() => root.update(render()));
}
beforeEach(() => {
  jest.resetAllMocks();
  signInAs('self');
  client = new QueryClient();
  mockAuth.canUsePrivateApi = true;
  mockNative = true;
  mockFocused = true;
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  signOutForTests();
  Platform.OS = originalPlatform;
});

it.each([
  { author: 'other' },
  { own: false },
  { canPost: false },
  { author: 'other', highlight: true },
])('keeps owner controls out of the viewer for %p', (options) => {
  mount(options);
  expect(viewer().onMore).toBeUndefined();
});
it('drops owner controls without an eligible private session', () => {
  mockAuth.canUsePrivateApi = false;
  mount();
  expect(viewer().onMore).toBeUndefined();
});
it.each([false, true])(
  'pauses playback and ignores a second menu tap while editing (highlight %s)',
  async (highlight) => {
    let finish!: () => void;
    actions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mount({ highlight, archive: !highlight });
    const more = viewer().onMore;
    act(() => {
      void more();
      void more();
    });
    expect(actions).toHaveBeenCalledTimes(1);
    expect(actions.mock.calls[0][0]).toBe('self');
    expect(!!actions.mock.calls[0][3]).toBe(highlight);
    expect(viewer().paused).toBe(true);
    expect(media().paused).toBe(true);
    act(() => media().onEnd());
    expect(select).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(viewer().paused).toBe(false);
    expect(media().paused).toBe(false);
  },
);
it('never exposes layer targets for withheld material', () => {
  mount({ revealed: false });
  expect(root.root.findAllByType(StoryLayers)).toHaveLength(0);
});
it('closes the viewer before following a page or an external destination', () => {
  mount();
  const open = root.root.findByType(StoryLayers).props.open;
  open({ href: '/@reader' });
  expect(select).toHaveBeenCalledWith(null);
  expect(mockPush).toHaveBeenCalledWith('/@reader');
  expect(select.mock.invocationCallOrder[0]).toBeLessThan(mockPush.mock.invocationCallOrder[0]);
  open({ url: 'https://example.test/' });
  expect(openExternalLink).toHaveBeenCalledWith('https://example.test/');
});

const currentItem = () => client.getQueryData<StoryTrayUser[]>(tray)?.[0].items[0];

it('offers the active author a real viewer count and waits for a profile selection', async () => {
  mount();
  expect(viewer()).toMatchObject({ viewerCount: 7 });
  expect(viewer().onReplyChange).toBeUndefined();
  expect(viewer().onReact).toBeUndefined();
  expect(viewer().onLike).toBeUndefined();
  await act(async () => viewer().onMore());
  expect(showStoryMenu).toHaveBeenCalledWith(
    expect.objectContaining({ owner: 'self' }),
    expect.any(Function),
  );
  jest.mocked(showStoryViewers).mockResolvedValue('/@friend');
  await act(async () => viewer().onViewers());
  expect(showStoryViewers).toHaveBeenCalledWith(
    expect.objectContaining({ viewer: 'self', owner: 'self' }),
  );
  expect(select).toHaveBeenCalledWith(null);
  expect(mockPush).toHaveBeenCalledWith('/@friend');
});

it.each([
  { ...other, highlight: true },
  { ...other, expired: true },
  { archive: true },
  { author: 'impostor' },
  { own: false },
])('does not expose a live action set for %p', (options) => {
  mount(options);
  expect(viewer().onViewers).toBeUndefined();
  expect(viewer().viewerCount).toBeUndefined();
  expect(viewer().onReplyChange).toBeUndefined();
  expect(viewer().onLike).toBeUndefined();
  expect(viewer().onReact).toBeUndefined();
});

it('keeps playback read-only when the session cannot use private APIs', () => {
  mockAuth.canUsePrivateApi = false;
  mount(other);
  expect(viewer().onMore).toBeUndefined();
  expect(viewer().onLike).toBeUndefined();
  expect(viewer().onReact).toBeUndefined();
  expect(viewer().onReplyChange).toBeUndefined();
  expect(viewer().onNext).toEqual(expect.any(Function));
});

it('does not create a private mention without permission to post', () => {
  mount({ ...other, canPost: false });
  expect(viewer().onReplyChange).toBeUndefined();
  expect(viewer().onReplySend).toBeUndefined();
  expect(viewer().onReact).toBeUndefined();
  expect(viewer().onMore).toEqual(expect.any(Function));
});

it('applies the heart immediately, ignores a duplicate press and rolls back on failure', async () => {
  let reject!: () => void;
  api.post.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = () => fail(new Error('Offline'));
      }),
  );
  mount(other);
  const like = viewer().onLike;
  let pending!: Promise<void>;
  act(() => {
    pending = like();
    void like();
  });
  expect(viewer().liked).toBe(true);
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post).toHaveBeenCalledWith('/stories/entry/like', undefined, expect.anything());
  await act(async () => {
    reject();
    await pending;
  });
  expect(viewer().liked).toBe(false);
  expect(currentItem()?.liked).toBe(false);
  expect(toast).toHaveBeenCalledWith('stories.actionFailed', { type: 'error' });
  await act(async () => viewer().onLike());
  expect(currentItem()?.liked).toBe(true);
});

it('unlikes an already-liked story on the server and in the tray', async () => {
  mount({ ...other, liked: true });
  expect(viewer().liked).toBe(true);
  await act(async () => viewer().onLike());
  expect(api.delete).toHaveBeenCalledWith('/stories/entry/like', expect.anything());
  expect(currentItem()?.liked).toBe(false);
});

it('pauses for reactions or overflow and preserves a manual pause after they close', () => {
  mount(other);
  act(() => viewer().onReactionPickerChange(true));
  expect(viewer().reactionPickerOpen).toBe(true);
  expect(viewer().paused).toBe(true);
  act(() => viewer().onReactionPickerChange(false));
  expect(viewer().paused).toBe(false);
  act(() => viewer().onOverflowOpenChange(true));
  expect(viewer().paused).toBe(true);
  act(() => viewer().onOverflowOpenChange(false));
  expect(viewer().paused).toBe(false);
  act(() => viewer().onPauseChange(true));
  act(() => viewer().onReactionPickerChange(true));
  act(() => viewer().onReactionPickerChange(false));
  expect(viewer().paused).toBe(true);
});

it('pauses for input, keeps the failed draft and retries only when asked', async () => {
  mount(other);
  act(() => viewer().onReplyFocusChange(true));
  expect(viewer().paused).toBe(true);
  expect(viewer().replyMaxLength).toBe(500);
  expect(viewer().labels.replyPlaceholder).toBe('privateMentions.replyPlaceholder');
  act(() => {
    viewer().onReplyChange('   ');
    viewer().onReplyFocusChange(false);
  });
  expect(viewer().onReplySend).toBeUndefined();
  act(() => viewer().onReplyChange('  Just between us  '));
  expect(viewer().paused).toBe(true);
  expect(viewer().reactions).toBeUndefined();
  act(() => media().onEnd());
  expect(select).not.toHaveBeenCalled();
  api.post.mockRejectedValueOnce(new Error('Unavailable'));
  await act(async () => viewer().onReplySend());
  expect(viewer().replyValue).toBe('  Just between us  ');
  expect(viewer().accessory).toBeDefined();
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post).toHaveBeenCalledWith(
    '/stories/entry/replies',
    { text: 'Just between us' },
    expect.anything(),
  );
  await act(async () => viewer().onReplySend());
  expect(api.post).toHaveBeenCalledTimes(2);
  expect(viewer().replyValue).toBe('');
  expect(viewer().accessory).toBeUndefined();
  expect(viewer().paused).toBe(false);
  expect(toast).toHaveBeenCalledWith('stories.replySent', { type: 'success' });
});

it('submits a reply once and never treats a subsequent reveal failure as an unsent reply', async () => {
  mount({ ...other, revealed: false });
  act(() => viewer().onReplyChange('A'.repeat(550)));
  expect(viewer().replyValue).toHaveLength(500);
  api.get.mockRejectedValueOnce(new Error('Unavailable'));
  const submit = viewer().onReplySend;
  await act(async () => Promise.all([submit(), submit()]).then(() => {}));
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.get).toHaveBeenCalledWith('/stories/entry', expect.anything());
  expect(currentItem()?.revealed).toBe(false);
  expect(viewer().replyValue).toBe('');
  expect(viewer().accessory).toBeUndefined();
  expect(toast).toHaveBeenCalledTimes(1);
});

it('re-reads a hidden story only after an allowed reaction and keeps it reader-scoped', async () => {
  mount({ ...other, revealed: false });
  const fresh = { ...currentItem(), revealed: true, text: 'Unlocked' };
  api.get.mockResolvedValue({ data: { story: fresh } });
  expect(viewer().reactions).toEqual(['😂', '😮', '😍', '😢', '👏', '🔥']);
  await act(async () => viewer().onReact('unavailable'));
  expect(api.post).not.toHaveBeenCalled();
  await act(async () => viewer().onReact('🔥'));
  expect(api.post).toHaveBeenCalledWith(
    '/stories/entry/reactions',
    { emoji: '🔥' },
    expect.anything(),
  );
  expect(api.get).toHaveBeenCalledWith('/stories/entry', expect.anything());
  expect(currentItem()).toMatchObject({ revealed: true, text: 'Unlocked' });
  expect(toast).toHaveBeenCalledWith('stories.reactionSent', { type: 'success' });
});

it('aborts a pending request on A to B to A and refuses a stale input callback', async () => {
  mount({ ...other, revealed: false });
  act(() => viewer().onReplyChange('Private to A'));
  const send = viewer().onReplySend;
  const like = viewer().onLike;
  await act(async () => {
    const pending = send();
    signInAs('another');
    signInAs('self');
    await pending;
    await like();
  });
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post.mock.calls[0][2]?.signal?.aborted).toBe(true);
  expect(api.get).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
  expect(root.root.findAllByType(StoryViewer)).toHaveLength(0);
  expect(select).toHaveBeenCalledWith(null);
});

it('hides the open page, draft and layer destinations after a reader switch', () => {
  mount(other);
  const open = root.root.findByType(StoryLayers).props.open;
  act(() => viewer().onReplyChange('A'));
  act(() => signInAs('b'));
  expect(root.root.findAllByType(StoryViewer)).toHaveLength(0);
  open({ href: '/@old' });
  expect(mockPush).not.toHaveBeenCalled();
});

it('keeps the shared post and its active stickers in the same overlay while holding playback', () => {
  mount({ ...other, post: true });
  expect(viewer().stories[0].media).toBeUndefined();
  expect(root.root.findAllByType(StoryMedia)).toHaveLength(1);
  const layer = root.root.findByType(StoryLayers);
  expect(layer.props).toMatchObject({ owner: 'other', viewer: 'self', disabled: false });
  act(() => layer.props.onHold(true));
  expect(viewer().paused).toBe(true);
  expect(viewer().onNext).toBeUndefined();
  expect(layer.props.disabled).toBe(false);
  act(() => root.root.findByType(StoryMedia).props.onEnd());
  expect(select).not.toHaveBeenCalled();
  act(() => layer.props.onStickerState('layer', { voted: 1 }));
  expect(currentItem()?.overlays[0].state).toEqual({ voted: 1 });
  act(() => layer.props.onHold(false));
  act(() => viewer().onNext());
  expect(select).toHaveBeenCalledWith(null);
});

it('keeps web shortcuts out of fields and sliders and suspends them while a sheet holds playback', () => {
  const add = window.addEventListener;
  const remove = window.removeEventListener;
  const keys = new Set<EventListenerOrEventListenerObject>();
  window.addEventListener = (name: string, listener: EventListenerOrEventListenerObject) => {
    if (name === 'keydown') keys.add(listener);
  };
  window.removeEventListener = (name: string, listener: EventListenerOrEventListenerObject) => {
    if (name === 'keydown') keys.delete(listener);
  };
  function fire(key: string, selector = '') {
    const preventDefault = jest.fn();
    const event = {
      key,
      preventDefault,
      stopPropagation: jest.fn(),
      target: { closest: (match: string) => Boolean(selector && match.includes(selector)) },
    } as unknown as Event;
    act(() => {
      for (const listener of keys) if (typeof listener === 'function') listener(event);
    });
    return preventDefault;
  }
  try {
    Platform.OS = 'web';
    mount(other);
    expect(fire('ArrowRight', 'input')).not.toHaveBeenCalled();
    expect(fire('ArrowRight', '[role="slider"]')).not.toHaveBeenCalled();
    expect(fire(' ', 'button')).not.toHaveBeenCalled();
    expect(fire(' ')).toHaveBeenCalled();
    expect(viewer().paused).toBe(true);
    act(() => viewer().onPauseChange(false));
    expect(viewer().paused).toBe(false);
    const hold = root.root.findByType(StoryLayers).props.onHold;
    act(() => hold(true));
    expect(fire('ArrowRight')).not.toHaveBeenCalled();
    act(() => hold(false));
    expect(select).not.toHaveBeenCalled();
    expect(fire('ArrowRight')).toHaveBeenCalled();
    expect(select).toHaveBeenCalledWith(null);
  } finally {
    act(() => root.unmount());
    window.addEventListener = add;
    window.removeEventListener = remove;
  }
});

it('offers only the tapped story’s emoji alongside the quick reactions', async () => {
  mount(other);
  const layer = root.root.findByType(StoryLayers);
  await act(async () => layer.props.onReact('💣'));
  expect(api.post).not.toHaveBeenCalled();
  await act(async () => layer.props.onReact('😎'));
  expect(api.post).toHaveBeenCalledWith(
    '/stories/entry/reactions',
    { emoji: '😎' },
    expect.anything(),
  );
  expect(api.post).toHaveBeenCalledTimes(1);
});

it('keeps the story paused until the editor closes even after the sticker itself releases it', async () => {
  const prompt = { kind: 'add_yours', overlayId: 'prompt', prompt: 'Favourite view' };
  let finish!: () => void;
  mockFromSticker.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  mount(other);
  const layer = root.root.findByType(StoryLayers);
  await act(async () => layer.props.compose({ ...prompt, overlayId: 'another' }));
  await act(async () =>
    layer.props.compose({ kind: 'answer', question: 'Where?', answer: 'Here' }),
  );
  expect(mockFromSticker).not.toHaveBeenCalled();
  let pending!: Promise<void>;
  act(() => {
    layer.props.onHold(true);
    pending = layer.props.compose(prompt);
    void layer.props.compose(prompt);
  });
  expect(mockFromSticker).toHaveBeenCalledTimes(1);
  expect(mockFromSticker).toHaveBeenCalledWith('self', prompt);
  act(() => layer.props.onHold(false));
  expect(viewer().paused).toBe(true);
  expect(layer.props.paused).toBe(true);
  expect(viewer().onNext).toBeUndefined();
  await act(async () => {
    finish();
    await pending;
  });
  expect(viewer().paused).toBe(false);
  expect(api.post).not.toHaveBeenCalled();
});

it('allows the author to share an answer only from the open question and only before session turnover', async () => {
  mount();
  const compose = root.root.findByType(StoryLayers).props.compose;
  const draft = { kind: 'answer', question: 'Where?', answer: 'Here' };
  await act(async () => compose({ ...draft, question: 'Another question' }));
  expect(mockFromSticker).not.toHaveBeenCalled();
  await act(async () => compose(draft));
  expect(mockFromSticker).toHaveBeenCalledWith('self', draft);
  act(() => {
    signInAs('next');
    signInAs('self');
  });
  await compose(draft);
  expect(mockFromSticker).toHaveBeenCalledTimes(1);
});

it.each(['web', 'restricted', 'guest', 'expired', 'archive', 'highlight'])(
  'does not mount an authoring handler on %s',
  (mode) => {
    mockNative = mode !== 'web';
    mockAuth.canUsePrivateApi = mode !== 'guest';
    mount({
      canPost: mode !== 'restricted',
      expired: mode === 'expired',
      archive: mode === 'archive',
      highlight: mode === 'highlight',
    });
    expect(root.root.findByType(StoryLayers).props.compose).toBeUndefined();
  },
);

it('focuses the private reply field from the reveal prompt without sending or unlocking', () => {
  mount({ ...other, revealed: false, prompt: true });
  const focus = jest.fn();
  viewer().replyInputRef.current = { focus };
  const reveal = root.root.findByType(StoryLayers).props.onReveal;
  act(() => reveal());
  expect(focus).toHaveBeenCalledTimes(1);
  expect(api.post).not.toHaveBeenCalled();
  expect(api.get).not.toHaveBeenCalled();
  expect(currentItem()?.revealed).toBe(false);
  act(() => signInAs('other-account'));
  reveal();
  expect(focus).toHaveBeenCalledTimes(1);
});

it('does not offer to reply to a locked story when posting is restricted', () => {
  mount({ ...other, canPost: false, revealed: false, prompt: true });
  expect(root.root.findByType(StoryLayers).props.onReveal).toBeUndefined();
  expect(viewer().onReplySend).toBeUndefined();
});

function soundPlayer() {
  const detach = jest.fn();
  const player = {
    play: jest.fn(),
    pause: jest.fn(),
    remove: jest.fn(),
    loop: false,
    addListener: jest.fn((_name: string, _update: (state: { error?: string }) => void) => ({
      remove: detach,
    })),
  };
  jest.mocked(createAudioPlayer).mockReturnValue(player as never);
  return { ...player, raw: player, detach };
}

it('plays only the opted-in song, pauses on hold, and releases it on mute', () => {
  const player = soundPlayer();
  mount({ ...other, music: true });
  expect(viewer().time).toContain('Artist · Example');
  expect(createAudioPlayer).not.toHaveBeenCalled();
  act(() => viewer().onMutedChange(false));
  expect(createAudioPlayer).toHaveBeenCalledWith('https://sample.example/preview');
  expect(player.raw.loop).toBe(true);
  expect(player.play).toHaveBeenCalledTimes(1);
  act(() => viewer().onPauseChange(true));
  expect(player.pause).toHaveBeenCalledTimes(1);
  expect(playbackSession.hasOther({})).toBe(false);
  act(() => viewer().onPauseChange(false));
  expect(player.play).toHaveBeenCalledTimes(2);
  expect(createAudioPlayer).toHaveBeenCalledTimes(1);
  act(() => viewer().onMutedChange(true));
  expect(player.remove).toHaveBeenCalledTimes(1);
  expect(player.detach).toHaveBeenCalledTimes(2);
});

it('waits for video readiness and keeps its original track silent when a music sticker supplies sound', () => {
  const player = soundPlayer();
  const refresh = mount({ ...other, music: true, movie: true });
  act(() => viewer().onMutedChange(false));
  expect(player.play).not.toHaveBeenCalled();
  act(() => media().onReady());
  expect(media().muted).toBe(true);
  expect(viewer().muted).toBe(false);
  expect(player.play).toHaveBeenCalledTimes(1);
  mockFocused = false;
  refresh();
  expect(media().paused).toBe(true);
  expect(media().muted).toBe(true);
  expect(player.pause).toHaveBeenCalled();
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(playbackSession.hasOther({})).toBe(false);
  act(() => signOutForTests());
  expect(player.remove).toHaveBeenCalledTimes(1);
});

it('does not offer a hidden song or its metadata to a locked reader', () => {
  mount({ ...other, music: true, revealed: false });
  expect(viewer().time).toBe('Yesterday');
  expect(viewer().onMutedChange).toBeUndefined();
  expect(createAudioPlayer).not.toHaveBeenCalled();
});

it('retires the lease on failed audio, including a failure after resuming', () => {
  const player = soundPlayer();
  mount({ ...other, music: true });
  act(() => viewer().onMutedChange(false));
  act(() => viewer().onPauseChange(true));
  act(() => viewer().onPauseChange(false));
  act(() => player.addListener.mock.calls[0][1]({ error: 'previous' }));
  expect(viewer().muted).toBe(false);
  act(() => player.addListener.mock.calls[1][1]({ error: 'current' }));
  expect(viewer().muted).toBe(true);
  expect(player.remove).toHaveBeenCalledTimes(1);
  expect(playbackSession.hasOther({})).toBe(false);
});

it('permits an explicit handoff and never steals playback when another player starts', () => {
  const old = jest.fn();
  const release = playbackSession.claim({}, old);
  const player = soundPlayer();
  mount({ ...other, music: true });
  expect(old).not.toHaveBeenCalled();
  act(() => viewer().onMutedChange(false));
  expect(old).toHaveBeenCalledTimes(1);
  const competing = jest.fn();
  let done!: () => void;
  act(() => {
    done = playbackSession.claim({}, competing);
  });
  expect(viewer().muted).toBe(true);
  expect(player.pause).toHaveBeenCalled();
  expect(player.remove).toHaveBeenCalledTimes(1);
  release();
  expect(playbackSession.hasOther({})).toBe(true);
  done();
});
