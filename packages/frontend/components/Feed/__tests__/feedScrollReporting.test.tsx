jest.mock('@/hooks/useFeedVisibility', () => ({ useFeedVisibility: jest.fn() }));
jest.mock('@/services/socketService', () => ({
  socketService: { subscribeToFeedUpdates: jest.fn(() => jest.fn()) },
}));
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  useScreenViewport: () => null,
  // The feed hands Bloom its scroll handler; Bloom's own chrome is not under test.
  useScreenScroll: ({ handler }: { handler?: unknown }) => ({
    onScroll: handler,
    contentInsets: { top: 0, bottom: 0 },
    scrollY: { value: 0 },
  }),
}));
import type React from 'react';
import { Activity } from 'react';
import { View } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

/**
 * HOW OFTEN THE JS THREAD HEARS ABOUT THE SCROLL.
 *
 * The chrome follows the feed on the UI thread: the feed hands its scroll to
 * Bloom's `useScreenScroll` as a worklet. The JS side only needs the offset for
 * bookkeeping (where to reopen the feed), and during a fling the JS thread is
 * busy building rows (~40ms each, measured on a Pixel 10 Pro), so it must not
 * be told on every event.
 *
 * Plus the part that keeps that honest: what gets PERSISTED when the scroll stops
 * is the offset the reader actually stopped at, not the last rationed sample.
 */

const scrollHandlers: {
  onScroll?: (event: { contentOffset: { y: number } }) => void;
  onEndDrag?: (event: { contentOffset: { y: number } }) => void;
  onMomentumEnd?: (event: { contentOffset: { y: number } }) => void;
} = {};

jest.mock('react-native-reanimated', () => {
  const React_ = require('react') as typeof import('react');
  const { View: RNView } = require('react-native') as typeof import('react-native');
  return {
    __esModule: true,
    default: {
      createAnimatedComponent: (component: unknown) => component,
      View: RNView,
    },
    // The handlers are captured rather than run: a worklet's whole point is
    // that it executes somewhere this test cannot follow, so the contract
    // under test is what it DOES when the UI thread calls it.
    useAnimatedScrollHandler: (handlers: typeof scrollHandlers) => {
      Object.assign(scrollHandlers, handlers);
      return handlers;
    },
    useSharedValue: (initial: number) => React_.useRef({ value: initial }).current,
    // `runOnJS` hops a worklet's call back to the JS thread; under jest there
    // is only one thread, so it is the identity.
    runOnJS: (fn: (...args: never[]) => unknown) => fn,
  };
});

const mockSetFeedScrollOffset = jest.fn();
const mockScrollToOffset = jest.fn();
const mockSavedOffsets = new Map<string, number>();
let mockItems: { key: string }[] = [];
let mockPostRevision = 0;

jest.mock('@/stores/feedScrollStore', () => ({
  getFeedScrollOffset: (key: string) => mockSavedOffsets.get(key) ?? 0,
  setFeedScrollOffset: (...args: unknown[]) => mockSetFeedScrollOffset(...args),
  getLocalPostRevision: () => mockPostRevision,
  subscribeToLocalPostRevision: () => () => undefined,
}));

jest.mock('@shopify/flash-list', () => {
  const React_ = require('react') as typeof import('react');
  const { View: RNView } = require('react-native') as typeof import('react-native');
  const FlashList = React_.forwardRef<unknown, { children?: React.ReactNode }>((props, ref) => {
    React_.useImperativeHandle(ref, () => ({ scrollToOffset: mockScrollToOffset }));
    return React_.createElement(RNView, null, props.children);
  });
  FlashList.displayName = 'MockFlashList';
  return { __esModule: true, FlashList };
});

jest.mock('@/hooks/useFeedState', () => ({
  useFeedState: ({ type }: { type: string }) => ({
    items: mockItems,
    slices: undefined,
    interstitials: undefined,
    hasMore: false,
    isLoading: false,
    error: null,
    feedScrollKey: type,
    refresh: jest.fn(),
    loadMore: jest.fn(),
    clearError: jest.fn(),
    fetchInitial: jest.fn(),
  }),
}));

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'reader' },
    isAuthenticated: true,
    canUsePrivateApi: true,
    signIn: jest.fn(),
  }),
}));

jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({ colors: { primary: '#1d9bf0', border: '#e1e8ed', background: '#fff' } }),
}));
jest.mock('@oxy.so/bloom/error-boundary', () => ({
  ErrorBoundary: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));
jest.mock('@oxy.so/bloom/scroll', () => ({ useScrollRestoration: () => undefined }));
jest.mock('@oxy.so/bloom/layout', () => ({ useHeaderDockInset: () => 0 }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useIsFocused: () => true,
}));

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

jest.mock('@/hooks/usePrivacyControls', () => ({
  usePrivacyControls: () => ({ blockedSet: new Set<string>() }),
}));

jest.mock('@/utils/feedTelemetry', () => ({
  resolveFeedDescriptor: () => 'for_you',
  useFeedImpressionTracker: () => ({ current: { syncVisible: jest.fn() } }),
}));

jest.mock('@oxy.so/bloom/video-playback', () => ({
  VideoViewabilityProvider: ({ children }: { children?: React.ReactNode }) => children ?? null,
  VideoViewabilityScope: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));

/**
 * The rows themselves are out of scope here, and importing them is not free: the
 * chain `feedRows → PostItem → postsStore → feedService` reaches the SDK, which
 * ships ESM this transform does not take.
 */
jest.mock('../feedRows', () => ({
  buildFeedRows: ({ items }: { items: typeof mockItems }) => items,
  renderFeedRow: () => null,
  feedRowKey: (row: { key?: string }) => row.key ?? 'row',
  feedRowType: () => 'post',
  feedRowStyles: { container: {}, list: {}, listEmbedded: {}, listContent: {} },
}));

jest.mock('../FeedHeader', () => ({ FeedHeader: () => null }));
jest.mock('../FeedFooter', () => ({ FeedFooter: () => null }));
jest.mock('../NewPostsPill', () => ({ NewPostsPill: () => null }));
jest.mock('../FeedEmptyState', () => ({ FeedEmptyState: () => null }));

// Every mock above must be installed first.
import Feed from '../Feed.native';
import { resetRevealOwnNewPost } from '@/hooks/useRevealOwnNewPost';

/** One screen of travel, sampled the way a scroll actually arrives. */
function scrollTo(offset: number) {
  act(() => {
    scrollHandlers.onScroll?.({ contentOffset: { y: offset } });
  });
}

describe('the feed’s scroll, as the chrome and the JS thread each see it', () => {
  let renderer: TestRenderer.ReactTestRenderer | undefined;

  beforeEach(() => {
    mockSetFeedScrollOffset.mockClear();
    act(() => {
      renderer = TestRenderer.create(<Feed type="for_you" />);
    });
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = undefined;
  });

  it('does not tell the JS thread about every one of them', () => {
    for (const offset of [4, 9, 17, 26, 38, 51, 63, 74, 88, 99]) scrollTo(offset);

    // A hundred pixels of travel is not a hundred pixels' worth of work:
    // nothing on the JS side is answering a different question yet.
    expect(mockSetFeedScrollOffset).not.toHaveBeenCalled();
  });

  it('tells it once the reader has actually travelled', () => {
    scrollTo(60);
    scrollTo(130);
    scrollTo(200);

    // 120px is the ration; 130 crosses it and 200 has not yet crossed the
    // next one.
    expect(mockSetFeedScrollOffset).toHaveBeenCalledTimes(1);
    expect(mockSetFeedScrollOffset).toHaveBeenCalledWith('for_you', 130);
  });

  it('persists where the reader stopped, not the last rationed sample', () => {
    scrollTo(130);
    mockSetFeedScrollOffset.mockClear();

    scrollTo(190);
    act(() => {
      scrollHandlers.onMomentumEnd?.({ contentOffset: { y: 190 } });
    });

    // Reopening the feed 60px above where it was left is exactly the kind of
    // small wrongness a coarse-only report would ship.
    expect(mockSetFeedScrollOffset).toHaveBeenCalledWith('for_you', 190);
  });

  it('persists the resting offset after a drag that never gained momentum', () => {
    scrollTo(300);
    mockSetFeedScrollOffset.mockClear();

    act(() => {
      scrollHandlers.onEndDrag?.({ contentOffset: { y: 341 } });
    });

    expect(mockSetFeedScrollOffset).toHaveBeenCalledWith('for_you', 341);
  });
});

describe('restoring a returning native feed', () => {
  let tree: TestRenderer.ReactTestRenderer | undefined;
  function show(type: 'for_you' | 'explore', count: number, scrollEnabled = true) {
    mockItems = Array.from({ length: count }, (_, index) => ({ key: `${type}-${index}` }));
    const screen = (
      <Feed
        type={type}
        scrollEnabled={scrollEnabled}
        reloadKey={count}
        listStickyHeaderComponent={type === 'for_you' ? <View /> : undefined}
      />
    );
    act(() => {
      if (tree) tree.update(screen);
      else tree = TestRenderer.create(screen);
    });
  }
  const frame = () =>
    act(() => {
      jest.runOnlyPendingTimers();
    });

  beforeEach(() => {
    jest.useFakeTimers();
    mockScrollToOffset.mockClear();
    mockSavedOffsets.set('for_you', 540);
    mockSavedOffsets.set('explore', 260);
  });
  afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined;
    mockItems = [];
    mockPostRevision = 0;
    resetRevealOwnNewPost();
    mockSavedOffsets.clear();
    jest.useRealTimers();
  });

  it('waits for posts even when Home already has a sticky tabs row', () => {
    show('for_you', 0);
    frame();
    expect(mockScrollToOffset).not.toHaveBeenCalled();
    show('for_you', 4);
    frame();
    expect(mockScrollToOffset).toHaveBeenCalledWith({ offset: 540, animated: false });
    show('for_you', 9);
    frame();
    expect(mockScrollToOffset).toHaveBeenCalledTimes(1);
  });

  it('keeps the scheduled restore when more rows arrive before the frame', () => {
    show('explore', 3);
    show('explore', 6);
    frame();
    expect(mockScrollToOffset.mock.calls).toEqual([[{ offset: 260, animated: false }]]);
  });

  it('still reveals a newly published post after the saved offset once the rows arrive', () => {
    mockPostRevision = 1;
    show('for_you', 0);
    frame();
    expect(mockScrollToOffset).not.toHaveBeenCalled();
    show('for_you', 4);
    frame();
    expect(mockScrollToOffset.mock.calls).toEqual([
      [{ offset: 540, animated: false }],
      [{ offset: 0, animated: true }],
    ]);
  });

  it('never applies a previous feed’s frame to its replacement', () => {
    show('for_you', 3);
    show('explore', 3);
    frame();
    expect(mockScrollToOffset.mock.calls).toEqual([[{ offset: 260, animated: false }]]);
  });

  it.each(['before', 'after'])(
    'restores Home exactly once if its Activity hides %s the frame and then returns',
    (timing) => {
      mockItems = [{ key: 'post' }];
      const page = (mode: 'visible' | 'hidden') => (
        <Activity mode={mode}>
          <Feed type="for_you" />
        </Activity>
      );
      act(() => {
        tree = TestRenderer.create(page('visible'));
      });
      if (timing === 'after') frame();
      act(() => tree?.update(page('hidden')));
      frame();
      expect(mockScrollToOffset).toHaveBeenCalledTimes(timing === 'after' ? 1 : 0);
      act(() => tree?.update(page('visible')));
      frame();
      expect(mockScrollToOffset.mock.calls).toEqual([[{ offset: 540, animated: false }]]);
    },
  );

  it('can return before the frame even if the intervening feed is empty', () => {
    show('for_you', 3);
    show('explore', 0);
    show('for_you', 3);
    frame();
    expect(mockScrollToOffset.mock.calls).toEqual([[{ offset: 540, animated: false }]]);
  });

  it('cancels the pending restore when an outer scroller takes over', () => {
    show('for_you', 3);
    show('for_you', 3, false);
    frame();
    expect(mockScrollToOffset).not.toHaveBeenCalled();
    show('for_you', 3);
    frame();
    expect(mockScrollToOffset.mock.calls).toEqual([[{ offset: 540, animated: false }]]);
  });
});
