import type { ReactElement, ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { EngagementAction } from '@oxy.so/bloom/engagement-bar';
import { PostQuickSend } from '@/components/Post/postQuickSend';
import { Button } from '@oxy.so/bloom/button';
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from '@oxy.so/bloom/dropdown-menu';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { Image } from 'expo-image';
import type { HydratedPost } from '@mention/shared-types';
import type { TFunction } from 'i18next';
import PostActions from '@/components/Post/PostActions';
import { CompactReplyComposer } from '@/components/Post/CompactReplyComposer';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { FollowButton } from '@/components/FollowButton';
import { Link } from '@/lib/navigation/router';
import { LinkSurface } from '@/components/common/LinkSurface';
import { ProfileHoverCard } from '@/components/ProfileHoverCard';
import { LinkSurface as WebLinkSurface } from '@/components/common/LinkSurface.web';
import VideoSearchResult from '@/components/search/VideoSearchResult';
import PostItem from '@/components/Feed/PostItem';
import { VideoPreviewCard, VideoPreviewGrid, VideoPreviewSkeleton } from '../VideoPreviewCard';
import {
  VideoRecommendations,
  VideoSuggestions,
  usePublishVideoSuggestions,
} from '../VideoSuggestions';
import { WatchDownload } from '../WatchDownload';
import { WatchVideoDetails } from '../WatchVideoDetails';
import { concealVideo, revealVideo, videoConsentKey } from '../videoWarning';
import { createWatchClock } from '../watchMedia';
import { watchVideo } from '../watchVideo';

const mockCommands = {
  requireSession: jest.fn(),
  toggleLike: jest.fn(),
  toggleSave: jest.fn(),
  toggleRepost: jest.fn(),
  share: jest.fn(),
  sendInAllo: jest.fn(),
};
const mockPush = jest.fn();
const mockSaveOpen = jest.fn();
const mockWatchSave = jest.fn((_post: HydratedPost, _commands: unknown) => ({
  saved: true,
  open: mockSaveOpen,
}));
const mockAsk = jest.fn();
const mockRepostMenu = jest.fn();
const mockWrite = jest.fn();
const mockToast = jest.fn();
const mockTranscript = jest.fn();
const mockShareLink = jest.fn();
const mockFeed = jest.fn();
const mockRefetch = jest.fn();
const mockGetVideos = jest.fn();
let mockCached: HydratedPost | undefined;
let mockUser: { id: string } | undefined;
let mockAuthResolved = true;
let mockLanguage: string | undefined;
let mockQueryOptions: { enabled: boolean; queryFn: (context: { signal: AbortSignal }) => unknown };
let mockQueryResult: { data?: { items: HydratedPost[] }; isPending?: boolean; isError?: boolean };

jest.mock('../WatchCaptionsToggle', () => ({ WatchCaptionsToggle: 'Captions' }));
jest.mock('@tanstack/react-query', () => ({
  useQuery: (options: typeof mockQueryOptions) => {
    mockQueryOptions = options;
    return { ...mockQueryResult, refetch: mockRefetch };
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockUser,
    isAuthResolved: mockAuthResolved,
    canUsePrivateApi: mockAuthResolved && Boolean(mockUser),
  }),
}));
jest.mock('@oxy.so/bloom/screen', () => ({ useScreenInsets: () => null }));
jest.mock('@oxy.so/bloom/video-controls', () => ({ VideoFullscreen: 'VideoFullscreen' }));
jest.mock('@oxy.so/bloom/dropdown-menu', () => ({
  DropdownMenu: 'DropdownMenu',
  DropdownMenuContent: 'DropdownMenuContent',
  DropdownMenuTrigger: 'DropdownMenuTrigger',
  DropdownMenuItem: 'DropdownMenuItem',
}));
jest.mock('@oxy.so/bloom/hooks', () => ({
  writeClipboardText: (url: string) => mockWrite(url),
}));
jest.mock('@oxy.so/bloom/toast', () => ({
  toast: (...args: unknown[]) => mockToast(...args),
}));
jest.mock('@/utils/shareLink', () => ({
  shareLink: (options: unknown) => mockShareLink(options),
}));
jest.mock('@gemies/sdk/ask/lean', () => ({ useAskGemie: () => ({ ask: mockAsk }) }));
jest.mock('@gemies/sdk/avatar', () => ({ GemieAvatarIcon: () => null }));
jest.mock('@oxy.so/bloom/engagement-bar', () => ({ EngagementAction: () => null }));
jest.mock('@/utils/webUrl', () => ({ webUrl: (path: string) => `https://mention.org${path}` }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (
      key: string,
      options?: {
        defaultValue?: string;
        formattedCount?: string;
        time?: string;
        count?: number;
        title?: string;
        link?: string;
      },
    ) =>
      key === 'videos.askGemiesPrompt'
        ? `${options?.title} (${options?.link})`
        : (options?.time ??
          (options?.formattedCount
            ? `${options.formattedCount} views`
            : (options?.defaultValue ?? key))),
    i18n: { resolvedLanguage: mockLanguage, language: 'en' },
  }),
}));
jest.mock('@/stores/postsStore', () => ({ usePostSelector: () => mockCached }));
jest.mock('@/services/feedService', () => ({
  feedService: { getMtnFeed: (...args: unknown[]) => mockGetVideos(...args) },
}));
jest.mock('@/components/watch/useWatchSave', () => ({
  useWatchSave: (post: HydratedPost, commands: unknown) => mockWatchSave(post, commands),
}));
jest.mock('@/components/Feed/postInteractions', () => ({
  usePostInteractions: () => mockCommands,
}));
jest.mock('@/components/Feed/showRepostMenu', () => ({
  showRepostMenu: (args: unknown) => mockRepostMenu(args),
}));
jest.mock('@/components/Feed/Feed', () => ({
  __esModule: true,
  default: (props: unknown) => {
    mockFeed(props);
    return null;
  },
}));
jest.mock('@/components/FollowButton', () => ({ FollowButton: () => null }));
jest.mock('@/components/Post/PostActions', () => ({
  __esModule: true,
  default: ({ shareAction }: { shareAction?: ReactElement }) => shareAction ?? null,
}));
jest.mock('@/components/Post/CompactReplyComposer', () => ({ CompactReplyComposer: () => null }));
jest.mock('@/components/videos/WatchPlaybackVideo', () => ({ WatchPlaybackVideo: () => null }));
jest.mock('../WatchDownload', () => ({ WatchDownload: 'WatchDownload' }));
jest.mock('../WatchTranscript', () => ({
  __esModule: true,
  default: (props: unknown) => {
    mockTranscript(props);
    return null;
  },
}));
jest.mock('@/components/common/LinkifiedText', () => ({
  LinkifiedText: ({ text }: { text: string }) => text,
}));
jest.mock('@/components/Feed/PostItem', () => ({ __esModule: true, default: 'PostItem' }));
jest.mock('@/lib/navigation/router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({ push: mockPush }),
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/stores/videoMuteStore', () => ({ useVideoMuteStore: () => false }));
jest.mock('@oxy.so/bloom/avatar', () => ({ Avatar: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({
  Button: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/skeleton', () => ({ Box: () => null }));

const t = ((key: string) => key) as TFunction;
const horizontal = {
  id: 'horizontal',
  type: 'video' as const,
  url: 'https://media.example.test/horizontal.mp4',
  posterUrl: 'https://media.example.test/horizontal.jpg',
  width: 1280,
  height: 720,
  durationSec: 65,
};

function post(id = 'watch', overrides: Partial<HydratedPost> = {}) {
  return {
    id,
    user: { id: 'author', username: 'alice', name: { displayName: 'Alice' } },
    content: { title: 'Train ride', text: 'Landscape footage #travel', media: [horizontal] },
    attachments: {},
    viewerState: {},
    engagement: { replies: 0, likes: 1, views: 1234 },
    metadata: { createdAt: '2024-02-01T12:00:00Z' },
    ...overrides,
  } as HydratedPost;
}

let tree: ReactTestRenderer | undefined;

function renderTree(element: ReactElement) {
  if (tree) tree.update(element);
  else tree = TestRenderer.create(element);
}

function render(element: ReactElement) {
  act(() => renderTree(element));
  if (!tree) throw new Error('Watch screen did not render');
  return tree.root;
}

async function renderSuggestions(element: ReactElement) {
  await act(async () => renderTree(element));
  if (!tree) throw new Error('Watch suggestions did not render');
  return tree.root;
}

function output() {
  return JSON.stringify(tree?.toJSON());
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCommands.requireSession.mockReturnValue(true);
  mockCached = undefined;
  mockUser = undefined;
  mockAuthResolved = true;
  mockLanguage = 'en';
  mockQueryResult = {};
  jest.useFakeTimers({ now: new Date('2024-02-04T12:00:00Z') });
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  jest.useRealTimers();
});

it('shows readable titles, live counts and expanded descriptions under the player', () => {
  const video = post('video', {
    content: {
      title: 'Ride with [@Alice](alice@example.test)',
      text: 'Start\nFollow the train\nStop at the bridge\nEnd of the route',
    },
  });
  mockCached = { ...video, engagement: { ...video.engagement, views: 89 } };
  const root = render(<WatchVideoDetails post={video} />);
  expect(output()).toContain('Ride with Alice');
  expect(output()).toContain('89 views · 3 days ago');
  expect(root.findByType(Link).props.href).toBe('/@alice/watch');
  expect(root.findAllByType(ProfileHoverCard).map((anchor) => anchor.props.username)).toEqual([
    'alice',
    'alice',
    'alice',
  ]);
  expect(root.findByType(FollowButton).props.userId).toBe('author');
  expect(output()).toContain('Show more');
  const descriptionToggle = () =>
    root.findAll(
      (item) =>
        item.props.accessibilityState?.expanded != null && typeof item.props.onPress === 'function',
    )[0];
  expect(descriptionToggle()?.props.accessibilityState.expanded).toBe(false);
  act(() => descriptionToggle()?.props.onPress());
  expect(output()).toContain('February 1, 2024');
  expect(output()).toContain('Show less');
  act(() => descriptionToggle()?.props.onPress());
  expect(output()).not.toContain('February 1, 2024');
});

function Rail({ current, watch = false }: { current?: HydratedPost; watch?: boolean }) {
  usePublishVideoSuggestions(current, Boolean(current));
  return <VideoSuggestions watch={watch} />;
}

it('shows suggestions without duplicating the author or replies in the wide Watch rail', async () => {
  const video = post();
  mockQueryResult = { data: { items: [video, post('another')] } };
  await renderSuggestions(<Rail watch />);
  expect(tree?.toJSON()).toBeNull();
  const root = await renderSuggestions(<Rail watch current={video} />);
  expect(output()).toContain('watch-video-rail');
  expect(root.findAllByType(Link).map((item) => item.props.href.params.id)).toEqual(['another']);
  expect(root.findAllByType(WatchVideoDetails)).toHaveLength(0);
  expect(root.findAllByType(PostActions)).toHaveLength(0);
  await renderSuggestions(<Rail watch />);
  expect(tree?.toJSON()).toBeNull();
});

it('asks Gemies only on press, using the visible title and canonical post link', () => {
  const video = post('train', { content: { title: 'Ride with [@Alice](alice@example.test)' } });
  const root = render(<WatchVideoDetails post={video} />);
  const action = root.findByType(PostActions).props.extraAction;
  expect(action.props.accessibilityLabel).toBe('videos.askGemies');
  expect(mockAsk).not.toHaveBeenCalled();
  act(() => action.props.onPress());
  expect(mockAsk).toHaveBeenCalledWith(undefined, {
    text: 'Ride with Alice (https://mention.org/p/train)',
  });
  const concealed = { ...video, metadata: { ...video.metadata, spoilerText: 'Warning' } };
  render(<WatchVideoDetails post={concealed} />);
  expect(root.findByType(PostActions).props.extraAction).toBeUndefined();
  const sensitive = { ...video, metadata: { ...video.metadata, isSensitive: true } };
  render(<WatchVideoDetails post={sensitive} />);
  expect(root.findByType(PostActions).props.extraAction).toBeUndefined();
  expect(output()).not.toContain('Ride with Alice');
  render(<WatchVideoDetails post={video} actionsOnly />);
  expect(root.findByType(PostActions).props.extraAction).toBeUndefined();
});

it('offers transcripts only for revealed video attachments and lazily closes on source change', async () => {
  const track = { lang: 'ca', label: 'Català', url: '/captions/ca.vtt', auto: false };
  const video = post('talk', {
    content: { media: [horizontal, { ...horizontal, id: 'talk', captions: [track] }] },
  });
  const first = createWatchClock(0);
  const second = createWatchClock(1);
  const root = render(<WatchVideoDetails post={video} clock={first} />);
  const triggers = () => root.findAllByProps({ testID: 'watch-transcript' });
  expect(triggers()).toHaveLength(0);
  render(<WatchVideoDetails post={video} clock={second} actionsOnly />);
  expect(triggers()).toHaveLength(0);
  const warned = { ...video, metadata: { ...video.metadata, spoilerText: 'Warning' } };
  render(<WatchVideoDetails post={warned} clock={second} />);
  expect(triggers()).toHaveLength(0);
  const consent = videoConsentKey(video.id, undefined);
  act(() => revealVideo(consent));
  expect(triggers()).toHaveLength(1);
  expect(mockTranscript).not.toHaveBeenCalled();
  await act(async () => triggers()[0].props.onPress());
  expect(mockTranscript).toHaveBeenCalledWith(
    expect.objectContaining({
      clock: second,
      captions: [{ language: 'ca', label: 'Català', url: track.url }],
    }),
  );
  act(() => mockTranscript.mock.calls[0][0].onClose());
  expect(triggers()[0].props.pressed).toBe(false);
  act(() => triggers()[0].props.onPress());
  expect(triggers()[0].props.pressed).toBe(true);
  render(<WatchVideoDetails post={video} clock={createWatchClock(1)} />);
  expect(triggers()[0].props.pressed).toBe(false);
  act(() => concealVideo(consent));
});

it('shares the chosen video and snapshots the visible timestamp when opening the menu', async () => {
  const clock = createWatchClock(2);
  const options = { label: 'Send in Allo', suggestions: jest.fn() };
  const targets = jest.fn(() => options);
  const root = render(
    <PostQuickSend.Provider value={targets}>
      <WatchVideoDetails post={post()} clock={clock} />
    </PostQuickSend.Provider>,
  );
  expect(root.findByType(DropdownMenuTrigger).props).toMatchObject({
    label: 'videos.share',
    asChild: true,
  });
  expect(root.findByType(EngagementAction).props.accessibilityLabel).toBe('videos.share');
  expect(root.findByType(EngagementAction).props.quickSend).toBe(options);
  expect(targets).toHaveBeenCalledWith('watch', 'videos.sendInAllo', {
    surface: 'watch',
    index: 2,
  });
  expect(options.suggestions).not.toHaveBeenCalled();
  expect(root.findAllByType(DropdownMenuItem)).toHaveLength(0);
  const toggle = (next: boolean) =>
    act(() => root.findByType(DropdownMenu).props.onOpenChange(next));
  const open = () => {
    toggle(true);
    return root.findAllByType(DropdownMenuItem).map((row) => row.props);
  };
  clock.update(0.9);
  expect(open().map((row) => row.children)).toEqual(['postActions.copyLink', 'videos.share']);
  toggle(false);
  clock.update(72.95);
  const [copy, fromTime, share] = open();
  clock.update(81);
  expect(fromTime.children).toBe('1:12');
  fromTime.onPress();
  await Promise.resolve();
  expect(mockWrite).toHaveBeenCalledWith('https://mention.org/watch/watch/2?t=72');
  expect(mockToast).toHaveBeenCalledWith('videos.link_copied', { type: 'success' });
  mockWrite.mockRejectedValueOnce(new Error('Clipboard blocked'));
  copy.onPress();
  await Promise.resolve();
  expect(mockWrite).toHaveBeenLastCalledWith('https://mention.org/watch/watch/2');
  expect(mockToast).toHaveBeenLastCalledWith('videos.share_failed', { type: 'error' });
  share.onPress();
  expect(mockShareLink).toHaveBeenCalledWith(
    expect.objectContaining({ url: 'https://mention.org/watch/watch/2' }),
  );
  expect(mockCommands.share).not.toHaveBeenCalled();
});

it('connects Watch actions and opens replies only on demand', () => {
  const video = post();
  mockUser = { id: 'author' };
  const root = render(<WatchVideoDetails post={video} />);
  const actions = root.findByType(PostActions).props;
  expect(root.findAllByType(FollowButton)).toHaveLength(0);
  expect(mockFeed).not.toHaveBeenCalled();
  mockCommands.requireSession.mockReturnValue(false);
  expect(actions.onLike()).toBe(false);
  actions.onRepost();
  expect(mockRepostMenu).not.toHaveBeenCalled();

  mockCommands.requireSession.mockReturnValue(true);
  expect(actions.onLike()).toBe(true);
  actions.onRepost();
  actions.onSave();
  actions.onShare();
  actions.onSendInAllo();
  const [{ onRepost, onQuote }] = mockRepostMenu.mock.lastCall as [
    { onRepost: () => void; onQuote: () => void },
  ];
  onRepost();
  onQuote();
  expect(mockCommands.toggleLike).toHaveBeenCalledWith(video, 'videos');
  expect(mockCommands.toggleRepost).toHaveBeenCalledWith(video, 'videos');
  expect(mockWatchSave).toHaveBeenCalledWith(video, mockCommands);
  expect(actions.isSaved).toBe(true);
  expect(mockSaveOpen).toHaveBeenCalledTimes(1);
  expect(mockCommands.toggleSave).not.toHaveBeenCalled();
  expect(mockCommands.share).toHaveBeenCalledWith(video);
  expect(mockCommands.sendInAllo).toHaveBeenCalledWith(video);
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/compose',
    params: { quotePostId: video.id },
  });

  act(() => actions.onReply());
  expect(root.findByType(CompactReplyComposer).props.postId).toBe(video.id);
  expect(mockFeed).toHaveBeenCalledWith(
    expect.objectContaining({ filters: { postId: video.id, parentPostId: video.id } }),
  );
  act(() => root.findByType(Button).props.onPress());
  expect(root.findAllByType(CompactReplyComposer)).toHaveLength(0);
});

it('keeps replies readable while a restricted viewer cannot quote or reply', () => {
  mockUser = { id: 'reader' };
  mockCommands.requireSession.mockReturnValue(true);
  const video = post('readable', { engagement: { replies: 2 } as HydratedPost['engagement'] });
  const root = render(
    <PostingAccessContext.Provider value={{ canPost: false, appealUrl: null }}>
      <WatchVideoDetails post={video} />
    </PostingAccessContext.Provider>,
  );
  const actions = root.findByType(PostActions).props;
  actions.onRepost();
  expect(mockRepostMenu).toHaveBeenCalledWith(expect.objectContaining({ quotesDisabled: true }));
  act(() => actions.onReply());
  expect(output()).toContain('watch-video-replies');
  expect(root.findAllByType(CompactReplyComposer)).toHaveLength(0);
});

it('handles missing metadata and readers who can open existing replies but cannot write them', () => {
  mockLanguage = undefined;
  const video = post('archived', {
    content: {},
    user: {} as HydratedPost['user'],
    metadata: { createdAt: 'invalid', replyPermission: ['nobody'] } as HydratedPost['metadata'],
    engagement: { replies: 4 } as HydratedPost['engagement'],
  });
  const root = render(<WatchVideoDetails post={video} />);
  expect(output()).toContain('Video');
  expect(output()).not.toContain('watch-video-metadata');
  expect(root.findAllByType(Link)).toHaveLength(0);
  act(() => root.findByType(PostActions).props.onReply());
  expect(output()).toContain('watch-video-replies');
  expect(root.findAllByType(CompactReplyComposer)).toHaveLength(0);

  const closed = { ...video, engagement: { ...video.engagement, replies: null } };
  const closedRoot = render(<WatchVideoDetails key="closed" post={closed} />);
  expect(closedRoot.findByType(PostActions).props.onReply).toBeUndefined();
});

it('requests horizontal recommendations for the current video and sorts related posts first', async () => {
  const current = post();
  mockUser = { id: 'reader' };
  const unrelated = post('unrelated', {
    user: { id: 'bob', username: 'bob' } as HydratedPost['user'],
    content: { title: 'Different topic', media: [horizontal] },
  });
  const related = post('related', {
    content: { title: 'Mountain train', text: '#TRAVEL', media: [horizontal] },
  });
  const portrait = post('portrait', {
    content: { media: [{ ...horizontal, width: 720, height: 1280 }] },
  });
  const hidden = post('sensitive', {
    content: { media: [{ ...horizontal, durationSec: undefined }] },
    user: {} as HydratedPost['user'],
    metadata: { ...current.metadata, isSensitive: true, createdAt: 'invalid' },
    engagement: { ...current.engagement, views: null },
  });
  mockQueryResult = { data: { items: [current, unrelated, portrait, related, hidden] } };
  const root = await renderSuggestions(<VideoRecommendations current={current} columns={2} />);
  expect(mockQueryOptions.enabled).toBe(true);
  const { signal } = new AbortController();
  mockQueryOptions.queryFn({ signal });
  expect(mockGetVideos).toHaveBeenCalledWith('videos', {
    limit: 16,
    orientation: 'landscape',
    signal,
  });
  expect(root.findAllByType(Link).map((item) => item.props.href.params.id)).toEqual([
    'related',
    'unrelated',
    'sensitive',
  ]);
  expect(root.findAllByType(Image)).toHaveLength(2);
  expect(output()).toContain('1:05');

  await renderSuggestions(<VideoRecommendations current={current} />);
  expect(root.findAllByType(Link)).toHaveLength(3);
});

it('keeps the suggestions rail idle without an active post and supports empty, loading, and retry', async () => {
  const current = post();
  mockAuthResolved = false;
  mockQueryResult = { isPending: true };
  const root = await renderSuggestions(<Rail />);
  expect(mockQueryOptions.enabled).toBe(false);
  expect(output()).not.toContain('No horizontal videos');

  mockAuthResolved = true;
  mockQueryResult = { data: { items: [] } };
  await renderSuggestions(<Rail current={current} />);
  expect(mockQueryOptions.enabled).toBe(true);
  expect(output()).toContain('No horizontal videos');

  mockQueryResult = { isError: true };
  await renderSuggestions(<Rail current={current} />);
  act(() => root.findByType(Button).props.onPress());
  expect(mockRefetch).toHaveBeenCalledTimes(1);
});

it('links a Continue watching card to its attachment without exposing the reader’s progress', () => {
  const video = watchVideo(post(), null);
  if (!video) throw new Error('Expected playable fixture');
  const root = render(<VideoPreviewCard video={video} position={20} locale="en" t={t} />);
  expect(root.findByType(Link).props.href).toEqual({
    pathname: '/watch/[id]/[mediaIndex]',
    params: { id: 'watch', mediaIndex: '0' },
  });
});

it('lets Expo own the web anchor click and forwards native activation to a pressable', () => {
  const video = watchVideo(post(), null);
  if (!video) throw new Error('No video');
  const root = render(<VideoPreviewCard video={video} locale="en" t={t} />);
  const child = root.findByType(Link).props.children;
  expect(child.type).toBe(LinkSurface);
  expect(child.props.accessibilityRole).toBe('link');
  expect(child.props.onPress).toBeUndefined();
  expect(LinkSurface).toBe(Pressable);
  expect(WebLinkSurface).toBe(View);
});

it('opens the matching video from a mixed post and remembers the search only on activation', () => {
  const onOpen = jest.fn();
  const result = post('mixed', {
    content: {
      media: [
        { ...horizontal, gifLike: true },
        { ...horizontal, durationSec: 239 },
        { ...horizontal, width: 720, height: 1280, durationSec: 240 },
        { ...horizontal, orientation: 'landscape', durationSec: 1200 },
      ],
    },
  });
  const wide = render(
    <VideoSearchResult
      horizontal
      post={result}
      filters={{ orientation: 'landscape', duration: 'medium' }}
      onOpen={onOpen}
    />,
  );
  expect(wide.findByType(VideoPreviewCard).props.horizontal).toBe(true);
  expect(wide.findByType(Link).props.href).toEqual({
    pathname: '/watch/[id]/[mediaIndex]',
    params: { id: 'mixed', mediaIndex: '3' },
  });
  expect(onOpen).not.toHaveBeenCalled();
  wide.findByType(Link).props.onPress();
  expect(onOpen).toHaveBeenCalledTimes(1);
  const compact = render(
    <VideoSearchResult
      horizontal={false}
      post={result}
      filters={{ orientation: 'vertical', duration: 'medium' }}
      onOpen={onOpen}
    />,
  );
  expect(compact.findByType(VideoPreviewCard).props.horizontal).toBe(false);
  expect(compact.findByType(Link).props.href).toEqual({
    pathname: '/clips',
    params: { postId: 'mixed', mediaIndex: '2' },
  });
});

it('keeps warned artwork hidden and falls back to the post without a playable matching video', () => {
  const result = post('sensitive', {
    content: {},
    attachments: { media: [{ ...horizontal, durationSec: 1201 }] },
    metadata: { ...post().metadata, spoilerText: 'Warning' },
  });
  const onOpen = jest.fn();
  const root = render(
    <VideoSearchResult
      horizontal={false}
      post={result}
      filters={{ duration: 'long' }}
      onOpen={onOpen}
    />,
  );
  expect(root.findAllByType(Image)).toHaveLength(0);
  expect(output()).toContain('Warning');
  const fallback = render(
    <VideoSearchResult
      horizontal={false}
      post={result}
      filters={{ duration: 'short' }}
      onOpen={onOpen}
    />,
  );
  expect(fallback.findByType(PostItem).props.post).toBe(result);
  expect(fallback.findByType(PostItem).props.onOpen).toBe(onOpen);
  expect(fallback.findAllByType(Link)).toHaveLength(0);
});

it('routes landscape cards to Watch and clips to the feed while keeping titles and artwork readable', () => {
  const video = watchVideo(post(), null);
  const clip = video && {
    ...video,
    mediaIndex: 2,
    post: post('clip', {
      content: { text: 'A short clip' },
      user: { id: 'bob', username: 'bob' } as HydratedPost['user'],
      metadata: { ...video.post.metadata, isSensitive: true, createdAt: 'invalid' },
    }),
  };
  const untitled = video && {
    ...video,
    poster: undefined,
    duration: undefined,
    post: post('untitled', {
      content: {},
      user: {} as HydratedPost['user'],
      metadata: { ...video.post.metadata, createdAt: 'invalid' },
      engagement: { ...video.post.engagement, views: null },
    }),
  };
  if (!video || !clip || !untitled) throw new Error('Expected playable fixtures');
  const root = render(
    <>
      <VideoPreviewGrid
        columns={2}
        cards={[
          <VideoPreviewCard key="video" video={video} locale="en" t={t} />,
          <VideoPreviewCard key="clip" video={clip} clip locale="en" t={t} />,
          <VideoPreviewCard key="untitled" video={untitled} locale="en" t={t} />,
        ]}
      />
      <VideoPreviewSkeleton />
      <VideoPreviewSkeleton clip />
    </>,
  );
  expect(root.findAllByType(Link).map((item) => item.props.href)).toEqual([
    { pathname: '/watch/[id]', params: { id: 'watch' } },
    { pathname: '/clips', params: { postId: 'clip', mediaIndex: '2' } },
    { pathname: '/watch/[id]', params: { id: 'untitled' } },
  ]);
  expect(root.findAllByType(Image)).toHaveLength(1);
  expect(output()).toContain('A short clip');
  expect(output()).toContain('videos.reel');
});

it('shows a boosted video’s amount on the catalogue and suggestion cards, and reads it aloud', async () => {
  const boosted = post('boosted', {
    paidPromotion: { adId: 'boost', isDonation: false },
    promotionBalance: { currency: 'EUR', amount: 1234.5 },
  });
  const video = watchVideo(boosted, null);
  if (!video) throw new Error('Expected playable fixture');
  const amounts = () =>
    root
      .findAll(({ type, props }) => String(type) === 'View' && props.testID === 'boost-amount')
      .map((chip) => chip.findByType(Text).props.children);
  const root = render(
    <BloomThemeProvider fonts={false}>
      <VideoPreviewCard video={video} locale="en" t={t} />
      <VideoPreviewCard video={{ ...video, post: post() }} locale="en" t={t} />
    </BloomThemeProvider>,
  );
  expect(amounts()).toEqual(['€1,234.50']);
  expect(root.findAllByProps({ accessibilityLabel: 'Train ride, Alice' })).not.toHaveLength(0);
  expect(
    root.findAllByProps({ accessibilityLabel: 'Train ride, Alice, promotion.received' }),
  ).not.toHaveLength(0);

  mockQueryResult = { data: { items: [boosted] } };
  // The rail's rows carry no views or date: the amount stands alone there.
  await renderSuggestions(
    <BloomThemeProvider fonts={false}>
      <VideoRecommendations current={post()} />
    </BloomThemeProvider>,
  );
  expect(amounts()).toEqual(['€1,234.50']);
});

it('scopes the download check to a signed-in viewer and a revealed video', () => {
  const clock = createWatchClock(3);
  const video = post('upload');
  const page = <WatchVideoDetails post={video} clock={clock} />;
  const downloads = () => tree?.root.findAllByType(WatchDownload) ?? [];
  render(page);
  expect(downloads()).toHaveLength(0);
  mockUser = { id: 'reader' };
  mockAuthResolved = false;
  render(<WatchVideoDetails post={video} clock={clock} />);
  expect(downloads()).toHaveLength(0);
  mockAuthResolved = true;
  render(page);
  expect(downloads()[0].props).toEqual({ viewerId: 'reader', postId: 'upload', mediaIndex: 3 });
  const hidden = { ...video, metadata: { ...video.metadata, isSensitive: true } };
  render(<WatchVideoDetails post={hidden} clock={clock} />);
  expect(downloads()).toHaveLength(0);
  render(<WatchVideoDetails post={video} clock={clock} actionsOnly />);
  expect(downloads()).toHaveLength(0);
});
