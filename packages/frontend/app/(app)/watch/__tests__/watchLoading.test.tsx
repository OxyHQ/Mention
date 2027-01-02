import { useEffect, type ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Screen } from '@oxy.so/bloom/screen';
import { Button } from '@oxy.so/bloom/button';
import { WatchVideoDetails } from '@/components/videos/WatchVideoDetails';
import { VideoRecommendations } from '@/components/videos/VideoSuggestions';
import WatchRoute from '../[id]';
import WatchCatalog from '@/components/watch/WatchCatalog';
import { useWatchVideos, WatchVideoGrid } from '@/components/watch/WatchVideos';
import type { VideoPreview } from '@/components/videos/watchVideo';

let mockPending = true;
let mockAccessFailed = false;
let mockCanPost = true;
let mockFocused = true;
let mockWidth = 390;
let mockVideo: object | undefined;
let mockReadError: unknown;
const mockRefetch = jest.fn();
let mockHasDeck = false;
const mockPublish = jest.fn();
const mockVideos = {
  hasNextPage: true,
  isFetching: false,
  isError: false,
  fetchNextPage: jest.fn(),
};
let mockEndReached: (() => void) | undefined;
let mockSelectTab: ((tab: string) => void) | undefined;
const mockPush = jest.fn();
const mockFeed = jest.fn();
type Page = { items: VideoPreview[]; hasMore: boolean; nextCursor?: string };
let mockPages: Page[] | undefined;
let mockQueryOptions: {
  queryFn: (input: { pageParam?: string; signal: AbortSignal }) => Promise<Page>;
  getNextPageParam: (
    page: Page,
    all: Page[],
    current: string,
    cursors: string[],
  ) => string | undefined;
};
let mockViewer: { id: string } | undefined = { id: 'reader' };

jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({
    data: mockVideo,
    isPending: mockPending,
    isError: Boolean(mockReadError),
    error: mockReadError,
    refetch: mockRefetch,
  }),
  useInfiniteQuery: (options: typeof mockQueryOptions) => {
    mockQueryOptions = options;
    return { ...mockVideos, data: mockPages && { pages: mockPages } };
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ isAuthResolved: true, user: mockViewer }),
}));
jest.mock('@/hooks/useCanPost', () => ({ useCanPost: () => mockCanPost }));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  default: () => ({ width: mockWidth, height: 850, fontScale: 1, scale: 1 }),
}));
jest.mock('@oxy.so/bloom/tabs', () => ({
  Tabs: ({ onValueChange }: { onValueChange: (tab: string) => void }) => {
    mockSelectTab = onValueChange;
    return null;
  },
  TabsTrigger: () => null,
}));
jest.mock('@/components/watch/WatchSpotlight', () => ({
  WatchSpotlight: () => null,
  spotlightHeight: () => 420,
}));
jest.mock('@/components/watch/FilmArt', () => ({ FilmCard: () => null }));
jest.mock('@/components/watch/WatchShelf', () => ({ WatchShelf: () => null }));
jest.mock('@/components/watch/watchData', () => ({
  useWatchCatalog: () => ({ isPending: false }),
}));
jest.mock('@/services/topicService', () => ({ topicService: {} }));
jest.mock('@/utils/webUrl', () => ({ webUrl: (path: string) => path }));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/screen', () => ({
  useScreenInsets: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
  ScreenScrollView: ({
    children,
    onEndReached,
  }: {
    children: ReactNode;
    onEndReached?: () => void;
  }) => {
    mockEndReached = onEndReached;
    return children;
  },
}));
jest.mock('@oxy.so/bloom/chip', () => ({
  Chip: () => null,
  ChipRow: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/skeleton', () => ({
  Region: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/lib/navigation/router', () => ({
  useIsFocused: () => mockFocused,
  useLocalSearchParams: () => ({ id: '01a26f7b-cf3e-7cc3-b4bb-066a0fc4e3c5' }),
  useRouter: () => ({ push: mockPush }),
}));
jest.mock('@oxy.so/bloom/panel-routing', () => ({ useOptionalPanelRouter: () => null }));
jest.mock('@/components/deck/useDeckAvailable', () => ({ useDeckAvailable: () => mockHasDeck }));
jest.mock('@/components/deck/deckSettings', () => ({ useDeckSettings: () => mockHasDeck }));
jest.mock('@/hooks/usePostReadAccess', () => ({
  usePostReadAccess: () => ({ allowed: !mockAccessFailed, failed: mockAccessFailed }),
}));
jest.mock('@/stores/postsStore', () => ({ usePostsStore: () => jest.fn() }));
jest.mock('@oxy.so/bloom/video-controls', () => ({ VideoFullscreen: 'VideoFullscreen' }));
jest.mock('@/components/videos/WatchPlaybackVideo', () => ({ WatchPlaybackVideo: () => null }));
jest.mock('@/components/SEO', () => ({ SEO: () => null }));
jest.mock('@/services/feedService', () => ({
  feedService: { getMtnFeed: (...args: unknown[]) => mockFeed(...args) },
}));
jest.mock('@/components/videos/VideoPreviewCard', () => ({
  VideoPreviewCard: () => null,
  VideoPreviewGrid: () => null,
  VideoPreviewSkeleton: () => null,
}));
jest.mock('@/components/videos/VideoSuggestions', () => ({
  VideoRecommendations: () => null,
  usePublishVideoSuggestions: (...args: unknown[]) => mockPublish(...args),
}));
jest.mock('@/components/videos/WatchVideoDetails', () => ({
  WatchVideoDetails: () => null,
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({
  WatchVideoSkeleton: () => {
    const { View } = require('react-native');
    return <View testID="watch-video-skeleton" />;
  },
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en' } }),
}));

describe('Watch post read errors', () => {
  afterEach(() => {
    mockReadError = undefined;
    mockVideo = undefined;
    mockAccessFailed = false;
    mockPending = true;
    mockRefetch.mockClear();
  });

  it.each([0, 408, 429, 500, 503])('offers a manual retry for a temporary %i failure', (status) => {
    mockPending = false;
    mockReadError = { status, message: 'Internal failure' };
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<WatchRoute />);
    });
    expect(JSON.stringify(tree.toJSON())).toContain('videos.load_failed');
    expect(JSON.stringify(tree.toJSON())).not.toContain('Internal failure');
    const retry = tree.root.findByType(Button);
    expect(retry.props.children).toBe('common.retry');
    act(() => retry.props.onPress());
    expect(mockRefetch).toHaveBeenCalledTimes(1);
    mockAccessFailed = true;
    act(() => tree.update(<WatchRoute />));
    expect(JSON.stringify(tree.toJSON())).toContain('videos.unavailable');
    expect(tree.root.findAllByType(Button)).toHaveLength(0);
    act(() => tree.unmount());
  });

  it.each([401, 403, 404, 410])(
    'hides stale data without offering a retry after a %i',
    (status) => {
      mockPending = false;
      mockReadError = { isAxiosError: true, response: { status } };
      mockVideo = { film: true };
      let tree!: TestRenderer.ReactTestRenderer;
      act(() => {
        tree = TestRenderer.create(<WatchRoute />);
      });
      expect(JSON.stringify(tree.toJSON())).toContain('videos.unavailable');
      expect(tree.root.findAllByType(Button)).toHaveLength(0);
      act(() => tree.unmount());
    },
  );
});

it('keeps the skeleton during access and post loading and replaces it with the unavailable state on failure', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<WatchRoute />);
  });
  expect(JSON.stringify(tree.toJSON())).toContain('watch-video-skeleton');

  // A rejected access check must surface the failure even with a disabled, pending query.
  mockAccessFailed = true;
  act(() => tree.update(<WatchRoute />));
  expect(JSON.stringify(tree.toJSON())).toContain('videos.unavailable');
  expect(JSON.stringify(tree.toJSON())).not.toContain('watch-video-skeleton');

  mockAccessFailed = false;
  mockPending = false;
  act(() => tree.update(<WatchRoute />));
  expect(JSON.stringify(tree.toJSON())).toContain('videos.unavailable');
  act(() => tree.unmount());
});

it('keeps details under the player and moves only suggestions to the wide Watch sidebar', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  mockVideo = {
    id: '01a26f7b-cf3e-7cc3-b4bb-066a0fc4e3c5',
    content: {
      media: [
        {
          id: 'clip',
          type: 'video',
          width: 1280,
          height: 720,
          url: 'https://example.test/video.mp4',
        },
      ],
    },
    user: {},
    metadata: {},
    attachments: {},
    viewerState: {},
  };
  try {
    act(() => {
      tree = TestRenderer.create(<WatchRoute />);
    });
    const screen = () => tree.root.findByType(Screen).props;
    expect(screen()).toMatchObject({
      colorPreset: 'mono',
      active: true,
      headerPlacement: 'overlay',
    });
    expect(screen().header.props).toMatchObject({ tone: 'onImage', titleReveal: 'onScroll' });
    expect(tree.root.findByType(WatchVideoDetails).props.post).toBe(mockVideo);
    expect(tree.root.findByType(VideoRecommendations).props.columns).toBe(2);
    expect(mockPublish).toHaveBeenLastCalledWith(mockVideo, false);
    mockWidth = 1440;
    act(() => tree.update(<WatchRoute />));
    expect(tree.root.findByType(WatchVideoDetails).props.post).toBe(mockVideo);
    expect(tree.root.findAllByType(VideoRecommendations)).toHaveLength(0);
    expect(mockPublish).toHaveBeenLastCalledWith(mockVideo, true);
    mockFocused = false;
    act(() => tree.update(<WatchRoute />));
    expect(screen().active).toBe(false);
    expect(mockPublish).toHaveBeenLastCalledWith(mockVideo, false);
    mockFocused = true;
    mockHasDeck = true;
    act(() => tree.update(<WatchRoute />));
    expect(tree.root.findByType(VideoRecommendations).props.current).toBe(mockVideo);
    expect(mockPublish).toHaveBeenLastCalledWith(mockVideo, false);
  } finally {
    act(() => tree?.unmount());
    mockWidth = 390;
    mockVideo = undefined;
    mockHasDeck = false;
    mockFocused = true;
  }
});

it('keeps the covered catalog at its previous width until it becomes visible again', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  const layout = (width: number) =>
    act(() => tree.root.findByType(Screen).props.onLayout({ nativeEvent: { layout: { width } } }));
  const inset = () => tree.root.findByType(WatchVideoGrid).props.inset;
  const focus = (active: boolean) => {
    mockFocused = active;
    act(() => tree.update(<WatchCatalog tab="videos" />));
  };
  try {
    act(() => {
      tree = TestRenderer.create(<WatchCatalog tab="videos" />);
    });
    layout(355);
    expect(inset()).toBe(16);
    focus(false);
    layout(790);
    expect(inset()).toBe(16);
    layout(0);
    focus(true);
    expect(inset()).toBe(32);
    layout(355);
    expect(inset()).toBe(16);
  } finally {
    act(() => tree?.unmount());
    mockFocused = true;
  }
});

it('uses the shared Watch theme and only offers upload when the reader can post', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  try {
    act(() => {
      tree = TestRenderer.create(<WatchCatalog tab="videos" />);
    });
    const screen = () => tree.root.findByType(Screen).props;
    expect(screen()).toMatchObject({ colorPreset: 'mono', active: true, headerPlacement: 'inset' });
    const upload = screen().header.props.actions({ compact: true });
    expect(upload.props.accessibilityLabel).toBe('videos.upload');
    upload.props.onPress();
    expect(mockPush).toHaveBeenCalledWith('/video-upload');
    mockCanPost = false;
    act(() => tree.update(<WatchCatalog tab="videos" />));
    expect(screen().header.props.actions).toBeUndefined();
  } finally {
    act(() => tree?.unmount());
    mockCanPost = true;
  }
});

it('loads from the scroll boundary, pauses while fetching, and navigates to the reel on the Clips tab', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<WatchCatalog tab="all" />);
  });
  act(() => mockEndReached?.());
  expect(mockVideos.fetchNextPage).toHaveBeenCalledTimes(1);
  expect(mockVideos.fetchNextPage).toHaveBeenCalledWith({ cancelRefetch: false });

  mockVideos.isFetching = true;
  act(() => tree.update(<WatchCatalog tab="all" />));
  expect(mockEndReached).toBeUndefined();

  mockVideos.isFetching = false;
  act(() => tree.update(<WatchCatalog tab="all" />));
  expect(mockEndReached).toBeDefined();
  act(() => mockSelectTab?.('clips'));
  expect(mockPush).toHaveBeenCalledWith('/watch/clips');
  act(() => tree.update(<WatchCatalog tab="films" />));
  expect(mockEndReached).toBeUndefined();
  mockViewer = undefined;
  act(() => tree.update(<WatchCatalog tab="videos" />));
  expect(mockEndReached).toBeUndefined();

  act(() => tree.unmount());
  mockViewer = { id: 'reader' };
});

type GridState = ReturnType<typeof useWatchVideos>;
function Grid({ report }: { report: (state: GridState) => void }) {
  const state = useWatchVideos('videos', 2);
  useEffect(() => report(state), [state, report]);
  return null;
}

it('prepares each page once, skips duplicate and portrait entries, and bounds sparse-topic reads', async () => {
  let videos!: GridState;
  const report = (state: GridState) => {
    videos = state;
  };
  let tree!: TestRenderer.ReactTestRenderer;
  mockVideos.fetchNextPage.mockClear();
  act(() => {
    tree = TestRenderer.create(<Grid report={report} />);
  });
  try {
    act(() => videos.setTopic('cinema'));
    const signal = new AbortController().signal;
    const media = { id: 'file', type: 'video', url: 'https://example.test/title.mp4', height: 720 };
    mockFeed.mockResolvedValueOnce({
      items: [
        { id: 'first', content: { media: [{ ...media, width: 1280 }] } },
        { id: 'portrait', content: { media: [{ ...media, width: 480 }] } },
      ],
      hasMore: true,
      nextCursor: 'page2',
    });
    const page = await mockQueryOptions.queryFn({ signal });
    expect(mockFeed).toHaveBeenCalledWith(
      'topic|cinema',
      expect.objectContaining({ signal, orientation: 'landscape' }),
    );
    expect(page.items.map(({ post }) => post.id)).toEqual(['first']);
    expect(mockQueryOptions.getNextPageParam(page, [page], 'page1', ['page1'])).toBe('page2');
    expect(mockQueryOptions.getNextPageParam(page, [page], 'page2', ['page2'])).toBeUndefined();
    mockPages = [page, { ...page, nextCursor: 'page3' }];
    act(() => tree.update(<Grid report={report} />));
    expect(videos.items).toEqual(page.items);
    expect(mockVideos.fetchNextPage).toHaveBeenCalledTimes(1);
    mockPages = Array.from({ length: 5 }, (_, n) => ({
      items: [],
      hasMore: true,
      nextCursor: String(n + 1),
    }));
    act(() => tree.update(<Grid report={report} />));
    expect(videos.manual).toBe(true);
    expect(videos.onEndReached).toBeUndefined();
    expect(mockVideos.fetchNextPage).toHaveBeenCalledTimes(1);
    expect(mockFeed).toHaveBeenCalledTimes(1);
  } finally {
    mockPages = undefined;
    act(() => tree.unmount());
  }
});
