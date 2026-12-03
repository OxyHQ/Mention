import type { ReactNode } from 'react';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';
import { StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import VideosScreen from '../(tabs)/videos';
import { resetReaderState } from '@/stores/readerStateStore';

/**
 * What the reel draws around a video whose shape differs from its slide: the
 * whole video over a blurred copy of its poster on a wide window, and exactly
 * the full-screen reel it always was on a phone held upright.
 *
 * The screen is the real one, from the feed response to the slide; players,
 * playback chrome and the surrounding app are stand-ins.
 */

let mockWindow = { width: 390, height: 844, scale: 1, fontScale: 1 };
let mockActiveIndex = 0;
let mockShowPoster = true;
const mockGetFeed = jest.fn();
const mockShareLink = jest.fn();
let mockPipOptions: { items: { id: string }[]; canPlay?: (item: { id: string }) => boolean };
let mockTrack: { title: string; artwork?: string } | null;
const mockShareBySlide = new Map<string, () => void>();
const mockCaptions: string[] = [];

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockWindow,
}));

jest.mock('@/hooks/useVideoFeed', () => ({
  useVideoFeed: ({ readPage }: { readPage: (type: string) => Promise<{ items: unknown[] }> }) => {
    const { useEffect, useState } = jest.requireActual<typeof import('react')>('react');
    const [posts, setPosts] = useState<unknown[]>([]);
    useEffect(() => {
      void readPage('videos').then((page) => setPosts(page.items));
    }, []);
    return {
      posts,
      sessionId: 1,
      setPosts,
      isLoading: false,
      hasLoadError: false,
      hasMore: false,
      loadingMore: false,
      currentVisibleIndex: mockActiveIndex,
      selectIndex: jest.fn(),
      selectPost: jest.fn(),
      activeFeed: 'videos',
      selectFeed: jest.fn(),
      target: null,
      refresh: jest.fn(),
      loadMore: jest.fn(),
    };
  },
}));
jest.mock('@/services/feedService', () => ({
  feedService: { getFeed: (...args: unknown[]) => mockGetFeed(...args) },
}));

jest.mock('@/hooks/useReelChrome', () => ({
  REEL_TIME_UPDATE_INTERVAL_S: 0.25,
  useReelChrome: () => ({
    videoViewRef: { current: null },
    showPoster: mockShowPoster,
    heartStyle: {},
    progressStyle: {},
    panResponder: { panHandlers: {} },
  }),
}));
jest.mock('@/hooks/useVideoPipSession', () => ({
  useVideoPipSession: (options: typeof mockPipOptions) => {
    mockPipOptions = options;
    return { ownerId: null, playing: null };
  },
}));
jest.mock('@/utils/shareLink', () => ({
  shareLink: (...args: unknown[]) => mockShareLink(...args),
}));
jest.mock('expo-blur', () => ({ BlurView: () => null }));
jest.mock('@/hooks/useReelImpressions', () => ({ useReelImpressions: jest.fn() }));
jest.mock('@/hooks/useMediaSessionTransport', () => ({
  useMediaSessionTransport: ({ track }: { track: typeof mockTrack }) => {
    mockTrack = track;
  },
}));
jest.mock('@/hooks/usePipTransportActions', () => ({ usePipTransportActions: jest.fn() }));
jest.mock('@/stores/videoPlayerRegistry', () => ({
  useVideoPlayerLease: () => ({}),
  releaseTransitionHold: jest.fn(),
  pendingVideoTransition: () => undefined,
  videoPlayerKey: (postId: string, mediaId: string) => `${postId}:${mediaId}`,
}));
jest.mock('@/lib/hlsPlayback', () => ({ needsJsHlsDecoder: () => false }));
jest.mock('@/components/common/PlaybackVideoView', () => ({ PlaybackVideoView: () => null }));
jest.mock('expo-video', () => ({ useVideoPlayer: () => ({}) }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
jest.mock('@oxy.so/bloom/media-flight', () => ({
  MediaFlightHost: function MediaFlightHost() {
    return null;
  },
  hasFlight: () => false,
  releaseFlight: jest.fn(),
  useMediaFlight: () => ({ handOff: jest.fn() }),
}));
jest.mock('@oxy.so/bloom/video-playback', () => ({
  VideoViewabilityProvider: ({ children }: { children: ReactNode }) => children,
}));

jest.mock('expo-router', () => ({ useRoute: () => ({ params: {} }) }));
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useLocalSearchParams: () => ({}),
  useIsFocused: () => true,
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ oxyServices: undefined, isAuthResolved: true, isAuthenticated: false }),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: {} }) }));
jest.mock('@oxy.so/bloom/panel-routing', () => ({ useOptionalPanelRouter: () => null }));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/avatar', () => ({ Avatar: () => null }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/bloom/loading', () => ({ SpinnerIcon: () => null }));
jest.mock('@/stores/postsStore', () => ({
  usePostsStore: Object.assign(() => jest.fn(), { getState: () => ({}) }),
  usePostSelector: () => undefined,
}));
jest.mock('@/stores/videoMuteStore', () => ({
  useVideoMuteStore: (selector: (state: unknown) => unknown) =>
    selector({ isMuted: true, loadMutedState: () => {} }),
}));
jest.mock('@/components/Feed/postInteractions', () => ({ usePostInteractions: () => ({}) }));
jest.mock('@/components/Post/postEngagementContext', () => ({
  useOpenPostEngagement: () => undefined,
  useVideoRepliesPanel: () => undefined,
}));
jest.mock('@/components/Post/PostActions', () => ({
  __esModule: true,
  default: ({ onShare, engagement }: { onShare: () => void; engagement: { slide?: string } }) => {
    mockShareBySlide.set(engagement.slide ?? '', onShare);
    return null;
  },
}));
jest.mock('@/components/FollowButton', () => ({ FollowButton: () => null }));
jest.mock('@/components/videos/VideoRepostBubble.bloom', () => {
  // `VideoRepostBubble`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ VideoRepostBubble: () => null }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, VideoRepostBubble: asView(mod.VideoRepostBubble) };
});
jest.mock('@/components/videos/VideoFeedTabs', () => ({ VideoFeedTabs: () => null }));
jest.mock('@/components/videos/videoContextRailState', () => ({
  usePublishVideoSuggestions: jest.fn(),
}));
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `VideoSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ VideoSkeleton: () => null }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, VideoSkeleton: asView(mod.VideoSkeleton) };
});
jest.mock('@/components/common/EmptyState.bloom', () => ({ EmptyState: () => null }));
jest.mock('@/components/common/LinkifiedText', () => ({
  LinkifiedText: ({ text }: { text: string }) => {
    mockCaptions.push(text);
    return null;
  },
}));
jest.mock('@/components/SEO', () => ({ SEO: () => null }));

/** The slide a desktop window gives the reel, and the height of a phone's. */
const DESKTOP = { window: { width: 1440, height: 900 }, slide: { width: 620, height: 884 } };
const PHONE = { window: { width: 390, height: 844 }, slide: { width: 390, height: 844 } };

const VERTICAL = { width: 1080, height: 1920 };
const LANDSCAPE = { width: 1920, height: 1080 };

function post(id: string, shape: { width?: number; height?: number; orientation?: 'portrait' }) {
  return {
    id,
    user: { id: 'author', username: 'alice', name: { displayName: 'Alice' } },
    content: {
      media: [
        {
          id: `media-${id}`,
          type: 'video',
          url: `https://media.example.test/${id}.mp4`,
          posterUrl: `https://media.example.test/${id}.jpg`,
          ...shape,
        },
      ],
    },
    attachments: {},
    viewerState: {},
    engagement: {},
    metadata: { createdAt: '2024-02-01T12:00:00Z' },
  };
}

let tree: TestRenderer.ReactTestRenderer | undefined;

async function mount(viewport: typeof DESKTOP, posts: ReturnType<typeof post>[]) {
  mockWindow = { ...viewport.window, scale: 1, fontScale: 1 };
  mockGetFeed.mockResolvedValue({ items: posts });
  await act(async () => {
    tree = TestRenderer.create(<VideosScreen />);
  });
  const root = tree?.root;
  if (!root) throw new Error('The reel did not render');
  const measured = root.findAll(
    (node) => node.type === View && typeof node.props.onLayout === 'function',
  )[0];
  await act(async () => {
    measured.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, ...viewport.slide } } });
  });
  return root;
}

const hosts = (root: ReactTestInstance) =>
  root.findAll((node) => (node.type as { name?: string }).name === 'MediaFlightHost');
/** The URL of every blurred copy on screen. */
const backdrops = (root: ReactTestInstance): string[] =>
  root
    .findAllByType(Image)
    .filter((node) => node.props.blurRadius !== undefined)
    .map((node) => node.props.source.uri);
/** The sharp posters: every image that is not a blurred copy. */
const posters = (root: ReactTestInstance) =>
  root.findAllByType(Image).filter((node) => node.props.blurRadius === undefined);
/** The layer each sharp poster is drawn on. */
const posterLayers = (root: ReactTestInstance) =>
  posters(root).map((image) => {
    let node = image.parent;
    while (node && node.type !== View) node = node.parent;
    return node?.props.className as string | undefined;
  });

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  jest.spyOn(Image, 'prefetch').mockResolvedValue(true);
});

beforeEach(() => {
  mockActiveIndex = 0;
  mockShowPoster = true;
  mockShareLink.mockClear();
  mockShareBySlide.clear();
  mockCaptions.length = 0;
  jest.mocked(Image.prefetch).mockClear();
  act(() => resetReaderState());
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
});

describe('the reel on a phone held upright', () => {
  it('fills the screen with a vertical video and draws no backdrop', async () => {
    const root = await mount(PHONE, [post('vertical', VERTICAL)]);

    expect(hosts(root)).toHaveLength(1);
    expect(hosts(root)[0].props.contentFit).toBe('cover');
    expect(hosts(root)[0].props.style).toBe(StyleSheet.absoluteFill);
    expect(backdrops(root)).toHaveLength(0);
    expect(posters(root).map((node) => node.props.contentFit)).toEqual(['cover']);
    expect(posterLayers(root)).toEqual(['bg-muted']);
  });

  it('keeps a landscape video on black bars, as before', async () => {
    const root = await mount(PHONE, [post('landscape', LANDSCAPE)]);

    expect(hosts(root)[0].props.contentFit).toBe('contain');
    expect(hosts(root)[0].props.style).toBe(StyleSheet.absoluteFill);
    expect(backdrops(root)).toHaveLength(0);
    expect(posterLayers(root)).toEqual(['bg-black']);
  });

  it('is not re-framed by a poster reporting its shape', async () => {
    const root = await mount(PHONE, [post('unmeasured', { orientation: 'portrait' })]);
    await act(async () => {
      posters(root)[0].props.onLoad({ source: { width: 1920, height: 1080 } });
    });

    expect(hosts(root)[0].props.contentFit).toBe('cover');
    expect(hosts(root)[0].props.style).toBe(StyleSheet.absoluteFill);
    expect(backdrops(root)).toHaveLength(0);
  });
});

describe('the reel on a wide window', () => {
  it('shows a whole vertical video, centred, over its blurred poster', async () => {
    const root = await mount(DESKTOP, [post('vertical', VERTICAL)]);

    expect(hosts(root)[0].props.contentFit).toBe('contain');
    expect(StyleSheet.flatten(hosts(root)[0].props.style)).toEqual({
      position: 'absolute',
      left: (620 - 884 * (9 / 16)) / 2,
      top: 0,
      width: 884 * (9 / 16),
      height: 884,
    });
    expect(backdrops(root)).toEqual(['https://media.example.test/vertical.jpg']);
    expect(posters(root).map((node) => node.props.contentFit)).toEqual(['contain']);
    // The poster's own layer is clear, so the backdrop shows beside it.
    expect(posterLayers(root)).toEqual([undefined]);
  });

  it('does the same for a landscape video instead of leaving black bars', async () => {
    const root = await mount(DESKTOP, [post('landscape', LANDSCAPE)]);

    expect(StyleSheet.flatten(hosts(root)[0].props.style)).toEqual({
      position: 'absolute',
      left: 0,
      top: (884 - 620 * (9 / 16)) / 2,
      width: 620,
      height: 620 * (9 / 16),
    });
    expect(backdrops(root)).toHaveLength(1);
  });

  it('keeps the backdrop once the video has painted and the poster is gone', async () => {
    mockShowPoster = false;
    const root = await mount(DESKTOP, [post('vertical', VERTICAL)]);

    expect(posters(root)).toHaveLength(0);
    expect(backdrops(root)).toHaveLength(1);
  });

  it('just fills when the video roughly matches the slide, with no second image', async () => {
    const root = await mount(DESKTOP, [post('close', { width: 700, height: 1000 })]);

    expect(hosts(root)[0].props.contentFit).toBe('cover');
    expect(hosts(root)[0].props.style).toBe(StyleSheet.absoluteFill);
    expect(backdrops(root)).toHaveLength(0);
    expect(root.findAllByType(Image)).toHaveLength(1);
  });

  it('frames a video with no stored shape by its poster', async () => {
    const root = await mount(DESKTOP, [post('unmeasured', { orientation: 'portrait' })]);
    expect(backdrops(root)).toHaveLength(0);

    await act(async () => {
      posters(root)[0].props.onLoad({ source: { width: 144, height: 256 } });
    });

    expect(hosts(root)[0].props.contentFit).toBe('contain');
    expect(backdrops(root)).toHaveLength(1);
  });

  it('draws no backdrop for a poster that failed to load', async () => {
    const root = await mount(DESKTOP, [post('vertical', VERTICAL)]);
    await act(async () => {
      posters(root)[0].props.onError();
    });

    expect(backdrops(root)).toHaveLength(0);
    expect(root.findAllByType(Image)).toHaveLength(0);
  });

  it('mounts a backdrop only beside the watched slide', async () => {
    mockActiveIndex = 2;
    const root = await mount(DESKTOP, [
      post('two-away', VERTICAL),
      post('neighbour', VERTICAL),
      post('watched', VERTICAL),
    ]);

    // The list renders the first two rows up front: two slides away, and next.
    expect(backdrops(root)).toEqual(['https://media.example.test/neighbour.jpg']);
  });
});

describe('the reel and a warned post', () => {
  const warned = (id: string, metadata: object) => ({
    ...post(id, VERTICAL),
    content: { ...post(id, VERTICAL).content, text: `caption of ${id}` },
    engagement: { slide: id },
    metadata: { createdAt: '2024-02-01T12:00:00Z', ...metadata },
  });
  const sensitive = warned('sensitive', { isSensitive: true });
  const spoiler = warned('spoiler', { spoilerText: 'injury' });
  const open = warned('open', {});
  const reveal = async (root: ReactTestInstance) => {
    const button = root.findAll(
      (node) =>
        node.props.accessibilityLabel === 'post.sensitiveContentTap' &&
        typeof node.props.onPress === 'function',
    )[0];
    await act(async () => {
      button.props.onPress();
    });
  };

  it.each([
    ['flagged sensitive', sensitive],
    ['carrying a content warning', spoiler],
  ])('mounts no backdrop, image or player on a wide window for a post %s', async (_l, slide) => {
    const root = await mount(DESKTOP, [slide]);

    expect(backdrops(root)).toHaveLength(0);
    expect(root.findAllByType(Image)).toHaveLength(0);
    expect(hosts(root)).toHaveLength(0);
    expect(Image.prefetch).not.toHaveBeenCalled();
  });

  it('mounts all three once the reader reveals it', async () => {
    const root = await mount(DESKTOP, [sensitive]);

    await reveal(root);

    expect(hosts(root)).toHaveLength(1);
    expect(backdrops(root)).toEqual(['https://media.example.test/sensitive.jpg']);
    expect(posters(root)).toHaveLength(1);
    expect(Image.prefetch).toHaveBeenCalledWith('https://media.example.test/sensitive.jpg');
  });

  it('keeps a content warning’s caption off the slide until it is opened', async () => {
    const root = await mount(PHONE, [spoiler]);
    expect(mockCaptions).toEqual([]);

    await reveal(root);

    expect(mockCaptions).toContain('caption of spoiler');
  });

  it('loads the neighbour at once when the watched slide is covered', async () => {
    const root = await mount(PHONE, [sensitive, open]);

    // The covered slide builds no player; the one after it already has its own.
    expect(hosts(root).map((host) => host.props.id)).toEqual(['reel:open']);
  });

  it('shares no caption of a covered video, and the caption once revealed', async () => {
    const root = await mount(PHONE, [spoiler]);
    await act(async () => {
      mockShareBySlide.get('spoiler')?.();
    });
    expect(mockShareLink.mock.calls[0][0].message).not.toContain('caption of spoiler');

    await reveal(root);
    await act(async () => {
      mockShareBySlide.get('spoiler')?.();
    });

    expect(mockShareLink.mock.calls[1][0].message).toContain('caption of spoiler');
  });

  it('hands the lock screen no artwork, and Picture-in-Picture no turn, while covered', async () => {
    const root = await mount(PHONE, [spoiler, open]);

    expect(mockTrack).toMatchObject({ title: 'injury', artwork: undefined });
    expect(mockPipOptions.items.map((item) => item.id)).toEqual(['spoiler', 'open']);
    expect(mockPipOptions.items.map((item) => mockPipOptions.canPlay?.(item))).toEqual([
      false,
      true,
    ]);

    await reveal(root);

    expect(mockTrack?.artwork).toBe('https://media.example.test/spoiler.jpg');
    expect(mockPipOptions.canPlay?.(mockPipOptions.items[0])).toBe(true);
  });
});
