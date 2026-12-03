import type { ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import WatchRoute from '../[id]';
import WatchHomeRoute from '../index';

let mockPending = true;
let mockPost: { id: string; metadata: Record<string, unknown> } | undefined;
let mockAccessFailed = false;
const mockVideos = {
  hasNextPage: true,
  isFetching: false,
  isError: false,
  fetchNextPage: jest.fn(),
};
let mockEndReached: (() => void) | undefined;
let mockSelectClips: (() => void) | undefined;

jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: mockPost, isPending: mockPending }),
  useInfiniteQuery: () => mockVideos,
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ isAuthResolved: true }),
}));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/screen', () => ({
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
  Chip: ({ children, onPress }: { children: string; onPress: () => void }) => {
    if (children === 'videos.clips') mockSelectClips = onPress;
    return null;
  },
  ChipRow: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/skeleton', () => ({
  Region: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/lib/navigation/router', () => ({
  useIsFocused: () => true,
  useLocalSearchParams: () => ({ id: 'video-1' }),
  useRouter: () => ({}),
}));
jest.mock('@oxy.so/bloom/panel-routing', () => ({ useOptionalPanelRouter: () => null }));
jest.mock('@/components/deck/useDeckAvailable', () => ({ useDeckAvailable: () => false }));
jest.mock('@/components/deck/deckSettings', () => ({ useDeckSettings: () => false }));
jest.mock('@/hooks/usePostReadAccess', () => ({
  usePostReadAccess: () => ({ allowed: !mockAccessFailed, failed: mockAccessFailed }),
}));
jest.mock('@/stores/postsStore', () => ({ usePostsStore: () => jest.fn() }));
jest.mock('@/components/common/VideoPlayer', () => () => null);
jest.mock('@/components/SEO', () => ({ SEO: () => null }));
jest.mock('@/services/feedService', () => ({ feedService: {} }));
jest.mock('@/components/videos/VideoPreviewCard', () => ({
  VideoPreviewCard: () => null,
  VideoPreviewGrid: () => null,
  VideoPreviewSkeleton: () => null,
}));
jest.mock('@/components/videos/watchVideo', () => ({
  watchVideo: (post: unknown) => (post ? { post, mediaIndex: 0 } : null),
}));
jest.mock('@/components/videos/WatchPlayerSurface', () => ({
  WatchPlayerSurface: () => {
    const { View } = require('react-native');
    return <View testID="watch-player" />;
  },
}));
jest.mock('@/components/videos/videoWarning', () => ({
  useRevealedVideos: (select: (state: { ids: Set<string> }) => boolean) =>
    select({ ids: new Set() }),
  concealVideo: () => undefined,
  revealVideo: () => undefined,
}));
jest.mock('@/components/videos/lazyVideoContext', () => ({
  VideoRecommendations: () => null,
  WatchVideoDetails: () => null,
}));
jest.mock('@/components/videos/videoContextRailState', () => ({
  usePublishWatchDetails: () => undefined,
}));
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `WatchVideoSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    WatchVideoSkeleton: () => {
      const { View } = require('react-native');
      return <View testID="watch-video-skeleton" />;
    },
  }))() as Record<string, unknown>;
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
  return { ...mod, WatchVideoSkeleton: asView(mod.WatchVideoSkeleton) };
});
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en' } }),
}));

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

it('loads the next catalog page from the scroll boundary and pauses while fetching or browsing clips', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<WatchHomeRoute />);
  });
  act(() => mockEndReached?.());
  expect(mockVideos.fetchNextPage).toHaveBeenCalledTimes(1);
  expect(mockVideos.fetchNextPage).toHaveBeenCalledWith({ cancelRefetch: false });

  mockVideos.isFetching = true;
  act(() => tree.update(<WatchHomeRoute />));
  expect(mockEndReached).toBeUndefined();

  mockVideos.isFetching = false;
  act(() => tree.update(<WatchHomeRoute />));
  expect(mockEndReached).toBeDefined();
  act(() => mockSelectClips?.());
  expect(mockEndReached).toBeUndefined();

  act(() => tree.unmount());
});

it("sizes the player's column to the player, so the details below it never draw over it on native", () => {
  mockPending = false;
  mockAccessFailed = false;
  mockPost = { id: 'video-1', metadata: {} };
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<WatchRoute />);
  });
  // A flex: 1 column inside the scroll content has a zero flex basis: Yoga gave it no
  // height, and the aspect-ratio player overflowed onto the title and description.
  const column = tree.root.findByProps({ testID: 'watch-player' }).parent?.parent;
  expect(JSON.stringify(column?.props.className ?? column?.props.style)).not.toMatch(
    /flex-1|"flex":1/,
  );
  act(() => tree.unmount());
  mockPost = undefined;
  mockPending = true;
});
