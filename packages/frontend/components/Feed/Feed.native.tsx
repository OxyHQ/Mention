import { useScreenScroll, useScreenViewport, useScreenVisible } from '@oxy.so/bloom/screen';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState, memo, forwardRef } from 'react';
import {
  View,
  RefreshControl,
  Platform,
  ScrollView,
  type LayoutChangeEvent,
  type ScrollViewProps,
  type ViewStyle,
  type ScrollViewInstance,
  type ViewInstance,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { useHeaderDockInset } from '@oxy.so/bloom/layout';
import Animated, {
  runOnJS,
  useAnimatedScrollHandler,
  useSharedValue,
  type AnimatedProps,
} from 'react-native-reanimated';
import { useScrollRestoration } from '@oxy.so/bloom/scroll';
import { useRevealOwnNewPost } from '@/hooks/useRevealOwnNewPost';
import { getItemKey } from '@/utils/feedUtils';
import type { FlashListProps, FlashListRef, ViewToken } from '@shopify/flash-list';
import { getFeedScrollOffset, setFeedScrollOffset } from '@/stores/feedScrollStore';
import { prefetchFeedImages } from '@/utils/feedImagePrefetch';
import type { FeedImagePost } from '@/utils/feedImages';
import {
  createViewableKeysStore,
  VideoViewabilityProvider,
  VideoViewabilityScope,
} from '@oxy.so/bloom/video-playback';
import {
  type FeedItem,
  type FeedRow,
  renderFeedRow,
  feedRowKey,
  feedRowType,
  feedRowStyles,
} from './feedRows';
import { type FeedProps, FeedErrorBoundary, areFeedPropsEqual, useFeedCore } from './useFeedCore';
import { FeedIslandList } from './island/FeedIslandList';
import { PostDetailIslandList } from '@/components/Post/island/PostDetailIslandList';
import { ProfileIslandList } from '@/components/Profile/island/ProfileIslandList';
import { benchLog } from '@/lib/bench';

/**
 * The feed drawn by the `FeedIsland` Compose island instead of the FlashList (Bloom ADR 0003, M1):
 * a bundle built with `EXPO_PUBLIC_BLOOM_ISLAND_FEED=1` only, for the measurement against this
 * list. Inlined at bundle time; without it the branch is dead.
 */
const ISLAND_FEED = process.env.EXPO_PUBLIC_BLOOM_ISLAND_FEED === '1';

// FlashList v2 auto-measures every row, so no estimate is needed. `drawDistance`
// is the one render-ahead lever that still applies, and it is measured in
// PIXELS of runway ahead of the viewport.
//
// 250 was too little to be runway at all. A post row on a Pixel 10 Pro is
// 600-900px tall, so 250px is a third of one row: at fling speed — 2000px/s is
// an ordinary flick — it buys about 125ms before the reader is looking at a row
// that has not been mounted yet, which is the "posts appear a few seconds
// later" the app was reported for. The trade it was protecting against is real
// but bounded: FlashList recycles, and `maxItemsInRecyclePool` below caps what
// those extra rows can cost.
//
// A little under half a screen is the number that makes the runway longer than
// the JS thread needs to build a row.
//
// Re-measured on a release build (#1103, docs/PERFORMANCE_BUDGETS.md): 500 and
// 250 drew no blank rows on a Pixel 8a, but saved no measurable JS time and
// 5-17 MB of RSS. The scroll's JS cost is Fabric re-laying out the tree, not
// render-ahead rows (#1280), so the margin stays.
const FEED_DRAW_DISTANCE = 1000;

/**
 * How far the reader has to travel before the scroll worklet tells the JS thread
 * where it is.
 *
 * The JS side wants the offset for two things, neither of which is per-frame
 * work: remembering where to reopen this feed, and noticing that the header has
 * left the screen so a video inside it stops claiming the audible slot. Both are
 * answered by "roughly here", and the exact resting offset arrives anyway when
 * the scroll ends. A sixth of a screen keeps the crossings honest while leaving
 * the JS thread free to build rows.
 */
const JS_SCROLL_REPORT_PX = 120;

/**
 * The list, as a reanimated component, so `onScroll` can be a worklet.
 *
 * Built once at module scope: `createAnimatedComponent` produces a new component
 * type on every call, and one built per render would remount the whole list on
 * every render of the feed.
 */
const AnimatedFlashList = Animated.createAnimatedComponent(
  // The row type survives the wrapper only if it is named here:
  // `createAnimatedComponent` erases the component's own generic, and an
  // erased `unknown` row would take `renderItem`, `keyExtractor` and
  // `getItemType` down with it.
  FlashList as React.ComponentType<FlashListProps<NativeFeedRow>>,
) as React.ComponentType<
  // And the ref is the list's own imperative handle, which is what the feed
  // registers as the active scrollable and drives on a restore. Reanimated
  // types its wrapper's ref as an `AnimatedRef`, which this one is not.
  AnimatedProps<FlashListProps<NativeFeedRow>> & {
    ref?: React.Ref<FlashListRef<NativeFeedRow>>;
  }
>;

// Impression viewability. `itemVisiblePercentThreshold: 50` matches the web
// IntersectionObserver's 50% gate. The ≥1s DWELL requirement is owned by the
// shared FeedImpressionTracker (not by `minimumViewTime`) so native and web
// qualify impressions identically; a small `minimumViewTime` only debounces
// FlashList's own callback against scroll jitter, it does NOT stack with the
// tracker's 1s gate. Must be a STABLE object — FlashList rejects a changing
// viewabilityConfig at runtime.
const IMPRESSION_VIEWABILITY_CONFIG = {
  itemVisiblePercentThreshold: 50,
  minimumViewTime: 100,
  waitForInteraction: false,
} as const;

interface AuxiliaryFeedRow {
  kind: 'auxiliary';
  key: 'content-header' | 'sticky-header' | 'leading';
  element: React.ReactElement;
}

type NativeFeedRow = FeedRow | AuxiliaryFeedRow;

const nativeFeedRowKey = (row: NativeFeedRow): string =>
  row.kind === 'auxiliary' ? `feed-${row.key}` : feedRowKey(row);

const nativeFeedRowType = (row: NativeFeedRow): string =>
  row.kind === 'auxiliary' ? `feed-${row.key}` : feedRowType(row);

const EMPTY_ROW_KEYS: readonly string[] = [];

/**
 * Viewability key this list publishes for its `ListHeaderComponent`. The header
 * is NOT a data row, so it never appears in `onViewableItemsChanged` — its
 * on-screen state is derived from this list's own scroll offset and the header's
 * measured height instead, and handed to the players inside it through a
 * {@link VideoViewabilityScope}.
 */
const FEED_HEADER_VIEWABILITY_KEY = 'feed-header';

/**
 * The post a row renders NESTED inside itself, mirroring `PostItem`'s own
 * `nestedPost` resolution. Structural on purpose: `FeedItem` is a union of post /
 * reply / boost shapes and only some members carry these fields.
 */
type NestedPostSource = {
  boost?: { originalPost?: { id?: string } | null } | null;
  quotedPost?: { id?: string } | null;
  originalPost?: { id?: string } | null;
};

/**
 * Every post key a viewable row can render a video under.
 *
 * `renderFeedRow` renders a BOOST as its original post, and a quote renders its
 * quoted post as a nested `PostItem` — each of those reports ITS OWN post id as
 * the video's viewability key. Publishing only the row item's key would leave a
 * boosted or quoted video permanently "not visible", i.e. never playing.
 */
function collectRowVideoKeys(item: FeedItem, into: string[]): void {
  into.push(getItemKey(item));
  const nesting = item as NestedPostSource;
  const nestedId =
    nesting.boost?.originalPost?.id ?? nesting.quotedPost?.id ?? nesting.originalPost?.id;
  if (nestedId) into.push(String(nestedId));
}

/**
 * The rows around the reader that hold a loaded video player before they are
 * on screen: two below the last viewable row (where the reader is heading) and
 * one above the first (a scroll back). A video row entering this window gets a
 * player from the shared pool and buffers its first seconds, so it is already
 * showing its first frame when it scrolls into view; a row leaving it hands
 * the player back. Measured in ROWS, not pixels: FlashList's `drawDistance`
 * mounts far more than this, and every mounted video row used to hold its own
 * ExoPlayer.
 */
const PRELOAD_ROWS_AHEAD = 2;
const PRELOAD_ROWS_BEHIND = 1;

/**
 * The rows around the reader whose images are fetched before they are drawn:
 * past FlashList's `drawDistance`, which mounts a row (and starts its images)
 * only about a screen ahead, too late for a fling. Rows behind were on screen,
 * so their images are already cached; one is kept for a fling that starts back.
 */
const PREFETCH_ROWS_AHEAD = 8;
const PREFETCH_ROWS_BEHIND = 2;

/** The posts of `rows[from..to]`, for the image prefetch. */
function rowPosts(rows: readonly NativeFeedRow[], from: number, to: number): FeedImagePost[] {
  const posts: FeedImagePost[] = [];
  for (let index = Math.max(0, from); index <= Math.min(rows.length - 1, to); index++) {
    const row = rows[index];
    if (row?.kind === 'post' && row.item) posts.push(row.item as FeedImagePost);
  }
  return posts;
}

/** Every key a row can render a video under, row keys for auxiliary rows. */
function collectNativeRowVideoKeys(row: NativeFeedRow, into: string[]): void {
  if (row.kind === 'auxiliary') into.push(nativeFeedRowKey(row));
  else if (row.kind === 'post' && row.item) collectRowVideoKeys(row.item, into);
}

/**
 * The header and the list's header wrapper are document content: their height
 * is their measured content height, so the following sticky row starts right
 * below them. FlashList may otherwise stretch the wrapper to the viewport when
 * it is the first child of a flex list.
 */
const LIST_HEADER_STYLE: ViewStyle = { flexGrow: 0, flexShrink: 0, alignSelf: 'stretch' };
const FEED_CONTAINER_BASE_STYLE: ViewStyle = { minHeight: 0 };
/** A scrolling feed fills its parent (Tailwind's `flex-1`: grow, shrink, a 0% basis). */
const FEED_CONTAINER_FILL_STYLE: ViewStyle = { flexGrow: 1, flexShrink: 1, flexBasis: '0%' };

/**
 * A non-scrolling ScrollView replacement for FlashList.
 * When the Feed is embedded inside a parent ScrollView (e.g. profile screen),
 * the FlashList's internal ScrollView must not intercept touch/pan gestures,
 * otherwise the parent cannot scroll when the user drags from within the feed area.
 *
 * On web we render a plain View instead of a ScrollView so the browser never
 * treats the inner container as a scrollable region. A ScrollView (even with
 * scrollEnabled={false}) renders as an overflow-auto div on web, which can
 * intercept wheel events and prevent the parent Animated.ScrollView from
 * receiving them.
 */
const NonScrollingScrollComponent = forwardRef<ScrollViewInstance, ScrollViewProps>(
  (props, ref) => {
    if (Platform.OS === 'web') {
      // On web, strip ScrollView-only props and render a plain View so
      // wheel events propagate naturally to the parent scroll container.
      const {
        scrollEnabled: _se,
        nestedScrollEnabled: _ne,
        showsVerticalScrollIndicator: _sv,
        showsHorizontalScrollIndicator: _sh,
        overScrollMode: _os,
        onScroll: _onScroll,
        scrollEventThrottle: _set,
        contentContainerStyle,
        refreshControl: _rc,
        stickyHeaderIndices: _shi,
        ...viewProps
      } = props;

      return (
        <View
          {...viewProps}
          ref={ref as React.Ref<ViewInstance>}
          style={[props.style, { overflow: 'visible' as const }]}
        >
          <View style={contentContainerStyle}>{props.children}</View>
        </View>
      );
    }

    return (
      <ScrollView
        {...props}
        ref={ref}
        scrollEnabled={false}
        nestedScrollEnabled={false}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        // On Android, disabling overScroll prevents the inner container from
        // consuming fling gestures that should propagate to the parent.
        overScrollMode="never"
      />
    );
  },
);
NonScrollingScrollComponent.displayName = 'NonScrollingScrollComponent';

/**
 * Makes `listRef` the screen viewport's scroll owner while `enabled` (the
 * focused, active, scrolling list). A hook of its own because the write to the
 * viewport's ref is one the React Compiler refuses: it costs this small hook
 * its memoization rather than the whole feed.
 */
function useScreenScrollOwner(listRef: React.RefObject<unknown>, enabled: boolean) {
  const ownerRef = useScreenViewport()?.scrollRef;
  useEffect(() => {
    if (!ownerRef || !enabled) return;
    const list = listRef.current;
    ownerRef.current = list;
    return () => {
      if (ownerRef.current === list) ownerRef.current = null;
    };
  }, [ownerRef, enabled, listRef]);
}

/**
 * The native feed: FlashList, scrolled on the UI thread. What the feed shows and
 * does comes from {@link useFeedCore}; this file owns only how it scrolls.
 */
const Feed = (props: FeedProps) => {
  const core = useFeedCore(props);
  const {
    props: {
      hideRefreshControl,
      scrollEnabled,
      style,
      contentContainerStyle,
      listContentHeaderComponent,
      listStickyHeaderComponent,
      islandTabs,
      islandDetail,
      islandProfile,
      listHeaderComponent,
      showComposeButton,
      onComposePress,
    },
    theme,
    router,
    openPostEngagement,
    feedState,
    feedRows,
    leading,
    handleLoadMore,
    handleRefresh,
    refreshing,
    feedDescriptor,
    impressionTracker,
    receivesOwnNewPost,
  } = core;

  const headerDockInset = useHeaderDockInset();
  // Bench (EXPO_PUBLIC_BLOOM_BENCH=1): the feed's rows, each hundred reached.
  const benchRows = useRef(0);
  useEffect(() => {
    const hundreds = Math.floor(feedRows.length / 100);
    if (hundreds > benchRows.current) {
      benchRows.current = hundreds;
      benchLog(`rows ${hundreds * 100}`);
    }
  }, [feedRows.length]);
  // Several feed screens stay mounted at once (the home feed behind a pushed
  // profile, the pager's other pages). Only the one the reader sees may drive
  // its Screen's chrome and answer a reselect; Bloom marks covered stack scenes
  // and hidden pages inactive, and a backgrounded app is not visible either.
  const isVisible = useScreenVisible();
  const flatListRef = useRef<FlashListRef<NativeFeedRow> | null>(null);
  useScreenScrollOwner(flatListRef, isVisible && scrollEnabled !== false);

  // Bloom is a no-op on native today, but pass the same identity sub-key used
  // on web so feeds hosted by one route can never share an offset if native
  // restoration becomes active.
  useScrollRestoration(flatListRef, {
    enabled: scrollEnabled !== false,
    key: feedState.feedScrollKey,
  });

  const listRows = useMemo<NativeFeedRow[]>(() => {
    const auxiliaryRows: AuxiliaryFeedRow[] = [];
    if (listContentHeaderComponent) {
      auxiliaryRows.push({
        kind: 'auxiliary',
        key: 'content-header',
        element: listContentHeaderComponent,
      });
    }
    if (listStickyHeaderComponent) {
      auxiliaryRows.push({
        kind: 'auxiliary',
        key: 'sticky-header',
        element: listStickyHeaderComponent,
      });
    }
    if (leading) {
      auxiliaryRows.push({ kind: 'auxiliary', key: 'leading', element: leading });
    }
    return auxiliaryRows.length > 0 ? [...auxiliaryRows, ...feedRows] : feedRows;
  }, [feedRows, listContentHeaderComponent, leading, listStickyHeaderComponent]);
  // Read by the viewability callback, which FlashList needs to keep one
  // identity for the life of the list, to find the rows around the viewable ones.
  const listRowsRef = useRef(listRows);
  useEffect(() => {
    listRowsRef.current = listRows;
  }, [listRows]);

  // Bloom intentionally delegates native restoration to the navigator, but a
  // route/tab swap can genuinely unmount a feed. Restore the last feed-scoped
  // offset once its retained rows are available; the imperative map avoids a
  // Zustand publication on every scroll frame.
  const restoredFeedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (scrollEnabled === false || !isVisible) {
      restoredFeedKeyRef.current = null;
      return;
    }
    if (listRows.length === 0) return;
    const key = feedState.feedScrollKey;
    if (restoredFeedKeyRef.current === key) return;
    restoredFeedKeyRef.current = key;

    const offset = getFeedScrollOffset(key);
    if (offset <= 0) return;
    const frame = requestAnimationFrame(() => {
      flatListRef.current?.scrollToOffset({
        offset,
        animated: false,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [feedState.feedScrollKey, isVisible, listRows.length, scrollEnabled]);

  // The viewer's own new post goes in at the head of this list, but FlashList
  // keeps the old first row still, so the post sat above it, cut off under the
  // header. Bring it into view the next time this feed is in front — after the
  // restore above, which is declared first and so lands first.
  const revealOwnNewPost = useCallback(() => {
    setFeedScrollOffset(feedState.feedScrollKey, 0);
    flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, [feedState.feedScrollKey]);
  useRevealOwnNewPost({
    feedKey: feedState.feedScrollKey,
    enabled: scrollEnabled !== false && isVisible && listRows.length > 0 && receivesOwnNewPost,
    scrollToTop: revealOwnNewPost,
  });

  // Memoize renderPostItem to prevent recreating on every render
  const renderPostItem = useCallback(
    ({ item: row }: { item: NativeFeedRow; index: number }) => {
      // An auxiliary row (sticky header, a profile's pinned post) IS a real list
      // row, so the list reports whether it is on screen — but the players inside
      // it are keyed by post id, which this list cannot know. Scope the subtree to
      // the ROW's own key so it goes silent when the row scrolls away.
      if (row.kind === 'auxiliary') {
        return (
          <VideoViewabilityScope viewabilityKey={nativeFeedRowKey(row)}>
            {row.element}
          </VideoViewabilityScope>
        );
      }
      return renderFeedRow(row, {
        router,
        threadLineColor: theme.colors.border,
        feedDescriptor,
        openPostEngagement,
      });
    },
    [router, theme.colors.border, feedDescriptor, openPostEngagement],
  );

  // Everything currently on screen, published to the video playback authority in
  // on-screen order (native has no IntersectionObserver, so this list IS the
  // visibility source for the players inside it). Two inputs feed it — FlashList's
  // viewability tokens for the rows, and this list's own scroll geometry for the
  // header, which is not a row — so both are held imperatively and the published
  // set is rebuilt from them, straight into the store the players subscribe to:
  // a viewability change re-renders the players whose rank moved, never the list.
  const [viewableVideoKeys] = useState(createViewableKeysStore);
  const rowViewableKeysRef = useRef<readonly string[]>(EMPTY_ROW_KEYS);
  const rowNearKeysRef = useRef<readonly string[]>(EMPTY_ROW_KEYS);
  const headerOnScreenRef = useRef(false);
  const headerBottomRef = useRef(0);
  const scrollOffsetRef = useRef(0);

  const publishViewableKeys = useCallback(() => {
    const keys = new Set<string>();
    // The header sits above every row, so publishing it first makes a video
    // inside it outrank the rows for the single audible slot while it shows.
    if (headerOnScreenRef.current) keys.add(FEED_HEADER_VIEWABILITY_KEY);
    for (const key of rowViewableKeysRef.current) keys.add(key);
    viewableVideoKeys.publish(keys, new Set(rowNearKeysRef.current));
  }, [viewableVideoKeys]);

  // The header spans [0, height) of the scrollable content, so
  // it is on screen exactly while the scroll offset has not passed its bottom
  // edge. Starts false: until it has been measured, silence is the safe answer.
  //
  // An EMBEDDED feed (`scrollEnabled === false`) is scrolled by a parent it can
  // neither see nor measure, so it genuinely cannot report this — and an
  // unreportable subtree resolves to silent, never to "assume visible".
  const ownsScroll = scrollEnabled !== false;
  const syncHeaderOnScreen = useCallback(() => {
    const onScreen = ownsScroll && scrollOffsetRef.current < headerBottomRef.current;
    if (headerOnScreenRef.current === onScreen) return;
    headerOnScreenRef.current = onScreen;
    publishViewableKeys();
  }, [ownsScroll, publishViewableKeys]);

  const handleHeaderLayout = useCallback(
    (event: LayoutChangeEvent) => {
      headerBottomRef.current = event.nativeEvent.layout.height;
      syncHeaderOnScreen();
    },
    [syncHeaderOnScreen],
  );

  // Impression tracking: reconcile the full viewable set on each change.
  // FlashList REQUIRES a stable onViewableItemsChanged identity (it warns/throws
  // on a changing callback), so this is created ONCE and reads both the tracker
  // through its ref. Reconcile geometry even while blurred; the shared core
  // pauses the tracker clock and resumes these visible rows when focused.
  const handleViewableItemsChanged = useCallback(
    ({
      viewableItems,
    }: {
      viewableItems: ViewToken<NativeFeedRow>[];
      changed: ViewToken<NativeFeedRow>[];
    }) => {
      const visibleUris: string[] = [];
      const rowKeys: string[] = [];
      let firstIndex = Number.POSITIVE_INFINITY;
      let lastIndex = Number.NEGATIVE_INFINITY;
      for (const token of viewableItems) {
        if (!token.isViewable) continue;
        const row = token.item as NativeFeedRow | undefined;
        if (!row) continue;
        if (token.index !== null && token.index !== undefined) {
          firstIndex = Math.min(firstIndex, token.index);
          lastIndex = Math.max(lastIndex, token.index);
        }
        // An auxiliary row produces no impression, but can hold a video (a
        // profile's pinned post), so it publishes its ROW key for the scope.
        if (row.kind === 'auxiliary') {
          rowKeys.push(nativeFeedRowKey(row));
          continue;
        }
        // Only post rows produce impressions — a recommendation card has no
        // post to report, and must never reach `/feed/mtn/interactions`.
        if (row.kind !== 'post' || !row.item) continue;
        visibleUris.push(getItemKey(row.item));
        collectRowVideoKeys(row.item, rowKeys);
      }
      rowViewableKeysRef.current = rowKeys;
      // No row viewable is the gap between one row leaving and the next being
      // reported (`minimumViewTime` holds a row back 100 ms), not the reader
      // moving away: the window stays where it was. Recomputed from nothing,
      // it emptied for that gap and the row scrolling in lost the player it
      // had preloaded (measured: detached and attached again 25 ms apart).
      if (lastIndex >= firstIndex) {
        const nearKeys: string[] = [];
        const rows = listRowsRef.current;
        const from = Math.max(0, firstIndex - PRELOAD_ROWS_BEHIND);
        const to = Math.min(rows.length - 1, lastIndex + PRELOAD_ROWS_AHEAD);
        for (let index = from; index <= to; index++) {
          if (index < firstIndex || index > lastIndex)
            collectNativeRowVideoKeys(rows[index], nearKeys);
        }
        rowNearKeysRef.current = nearKeys;
        prefetchFeedImages(
          rowPosts(rows, firstIndex - PREFETCH_ROWS_BEHIND, lastIndex + PREFETCH_ROWS_AHEAD),
        );
      }
      publishViewableKeys();
      impressionTracker.current.syncVisible(visibleUris);
    },
    [impressionTracker, publishViewableKeys],
  );

  const keyExtractor = useCallback((row: NativeFeedRow) => nativeFeedRowKey(row), []);

  // CRITICAL: getItemType helps FlashList properly recycle components
  const getItemType = useCallback((row: NativeFeedRow) => nativeFeedRowType(row), []);

  // Optimized data hash for FlashList extraData - only recalculate when rows change.
  // Keys off `feedRowKey` so it covers BOTH row kinds (a post id is meaningless
  // for a recommendation card).
  const dataHash = useMemo(() => {
    const count = listRows.length;
    if (count === 0) return 'empty';
    const firstKey = nativeFeedRowKey(listRows[0]);
    const lastKey = nativeFeedRowKey(listRows[count - 1]);
    const midKey = count > 2 ? nativeFeedRowKey(listRows[Math.floor(count / 2)]) : '';
    return `${count}-${firstKey}-${midKey}-${lastKey}`;
  }, [listRows]);

  /**
   * The bookkeeping a scroll owes the JS thread: where to reopen this feed, and
   * whether the header (which is not a row, so no viewability token describes
   * it) still has a video on screen.
   *
   * Called from the scroll worklet through `runOnJS`, and deliberately NOT once
   * per frame — see the handler below.
   */
  const reportScrollOffset = useCallback(
    (offsetY: number) => {
      if (scrollEnabled === false || !isVisible) return;
      setFeedScrollOffset(feedState.feedScrollKey, offsetY);
      scrollOffsetRef.current = offsetY;
      syncHeaderOnScreen();
    },
    [feedState.feedScrollKey, scrollEnabled, isVisible, syncHeaderOnScreen],
  );

  /** The last offset handed to the JS thread, so the worklet can ration them. */
  const lastReportedOffset = useSharedValue(0);

  /**
   * THE CHROME MOVES ON THE UI THREAD. The feed hands its scroll to Bloom's
   * `useScreenScroll` (below) as a worklet, so the header collapse and the
   * bottom bar follow the frame the scroll happened, whatever JS is doing —
   * during a fling the JS thread is busy building rows (~40ms of JS per row
   * measured on a Pixel 10 Pro).
   *
   * The JS side still needs the offset, but not sixty times a second: it is
   * reported every `JS_SCROLL_REPORT_PX` of travel, and exactly once more when
   * the scroll comes to rest — so what gets persisted for a reopen is the
   * offset the reader actually stopped at, not a rounded-off one.
   */
  const handleScrollEvent = useAnimatedScrollHandler({
    onScroll: (event) => {
      'worklet';
      const offsetY = event.contentOffset.y;
      if (Math.abs(offsetY - lastReportedOffset.value) < JS_SCROLL_REPORT_PX) return;
      lastReportedOffset.value = offsetY;
      runOnJS(reportScrollOffset)(offsetY);
    },
    onEndDrag: (event) => {
      'worklet';
      lastReportedOffset.value = event.contentOffset.y;
      runOnJS(reportScrollOffset)(event.contentOffset.y);
    },
    onMomentumEnd: (event) => {
      'worklet';
      lastReportedOffset.value = event.contentOffset.y;
      runOnJS(reportScrollOffset)(event.contentOffset.y);
    },
  });

  // The feed is its Screen's scroller: Bloom drives the chrome from it, pads it
  // clear of the header and the bottom bar, records its metrics, and moves it
  // on a reselect.
  const screenScroll = useScreenScroll({
    active: isVisible && ownsScroll,
    handler: handleScrollEvent,
    scrollToOffset: (offset) => flatListRef.current?.scrollToOffset({ offset, animated: true }),
  });

  // Memoize RefreshControl to prevent recreation on every render.
  const refreshControl = useMemo(() => {
    if (hideRefreshControl) return undefined;
    return (
      <RefreshControl
        refreshing={refreshing}
        onRefresh={handleRefresh}
        colors={[theme.colors.primary]}
        tintColor={theme.colors.primary}
        // The list runs under the header: the spinner starts below it.
        progressViewOffset={screenScroll.contentInsets.top}
      />
    );
  }, [
    hideRefreshControl,
    refreshing,
    handleRefresh,
    theme.colors.primary,
    screenScroll.contentInsets.top,
  ]);

  const containerStyle = feedRowStyles.container;

  // Memoize list content style. A feed that owns its scroll clears the bottom
  // bar it scrolls under; caller-supplied `contentContainerStyle` is applied
  // last so an explicit override still wins.
  const listContentStyle = useMemo(
    () => [
      feedRowStyles.listContent,
      ownsScroll
        ? {
            paddingTop: screenScroll.contentInsets.top,
            paddingBottom: screenScroll.contentInsets.bottom,
          }
        : null,
      contentContainerStyle,
    ],
    [contentContainerStyle, ownsScroll, screenScroll.contentInsets],
  );

  // FlashList accepts style arrays; preserve the caller's style directly.
  const listStyle = useMemo(
    () => [scrollEnabled === false ? feedRowStyles.listEmbedded : feedRowStyles.list, style],
    [style, scrollEnabled],
  );

  // Memoize header component. The header is not a data row, so it gets no
  // viewability token: it is measured here instead, and the players inside it —
  // the focused post on the post-detail screen, for one — read the resulting
  // on-screen state through the scope rather than being assumed visible.
  const headerComponent = useMemo(
    () => (
      <VideoViewabilityScope viewabilityKey={FEED_HEADER_VIEWABILITY_KEY}>
        <View onLayout={handleHeaderLayout} style={LIST_HEADER_STYLE}>
          {core.header}
        </View>
      </VideoViewabilityScope>
    ),
    [core.header, handleHeaderLayout],
  );

  const hasAuxiliaryRows = listRows.length > feedRows.length;
  const renderedEmptyComponent = hasAuxiliaryRows ? null : core.emptyState;
  const renderedFooterComponent =
    feedRows.length === 0 && hasAuxiliaryRows ? core.emptyState : core.footer;

  // A person's Profile: its summary in the island's header slot, its tab strip pinned as the
  // first row, then the pinned post and the posts.
  if (ISLAND_FEED && scrollEnabled !== false && islandProfile) {
    return (
      <FeedErrorBoundary>
        <View style={[FEED_CONTAINER_BASE_STYLE, FEED_CONTAINER_FILL_STYLE, containerStyle]}>
          <ProfileIslandList
            profile={islandProfile}
            rows={feedRows}
            router={router}
            feedDescriptor={feedDescriptor}
            onLoadMore={handleLoadMore}
            topInset={ownsScroll ? screenScroll.contentInsets.top : 0}
            bottomInset={ownsScroll ? screenScroll.contentInsets.bottom : 0}
          />
        </View>
      </FeedErrorBoundary>
    );
  }

  // Post detail's thread: the focused post and the thread above it in the island's header slot,
  // the replies its rows.
  if (ISLAND_FEED && scrollEnabled !== false && islandDetail) {
    return (
      <FeedErrorBoundary>
        <View style={[FEED_CONTAINER_BASE_STYLE, FEED_CONTAINER_FILL_STYLE, containerStyle]}>
          <PostDetailIslandList
            post={islandDetail.post}
            ancestors={islandDetail.ancestors}
            rows={feedRows}
            router={router}
            feedDescriptor={feedDescriptor}
            onLoadMore={handleLoadMore}
            topInset={ownsScroll ? screenScroll.contentInsets.top : 0}
            bottomInset={ownsScroll ? screenScroll.contentInsets.bottom : 0}
          />
        </View>
      </FeedErrorBoundary>
    );
  }

  // The island draws the feed's rows and its own tabs and composer; a list with React Native
  // rows above it (Profile's header) stays React Native's until the island takes a header.
  const islandDrawsHeader = (!hasAuxiliaryRows && !listHeaderComponent) || islandTabs !== undefined;
  if (ISLAND_FEED && scrollEnabled !== false && islandDrawsHeader) {
    return (
      <FeedErrorBoundary>
        <View style={[FEED_CONTAINER_BASE_STYLE, FEED_CONTAINER_FILL_STYLE, containerStyle]}>
          <FeedIslandList
            rows={feedRows}
            router={router}
            feedDescriptor={feedDescriptor}
            onLoadMore={handleLoadMore}
            topInset={ownsScroll ? screenScroll.contentInsets.top : 0}
            bottomInset={ownsScroll ? screenScroll.contentInsets.bottom : 0}
            tabs={islandTabs}
            composer={showComposeButton === true}
            onComposePress={onComposePress}
          />
        </View>
      </FeedErrorBoundary>
    );
  }

  return (
    <FeedErrorBoundary>
      <View
        style={[
          FEED_CONTAINER_BASE_STYLE,
          scrollEnabled !== false && FEED_CONTAINER_FILL_STYLE,
          scrollEnabled !== false && containerStyle,
        ]}
      >
        {/* This list owns viewability for every video inside it: a player
                    whose row is not viewable is not visible, so it cannot play. */}
        <VideoViewabilityProvider store={viewableVideoKeys}>
          <AnimatedFlashList
            ref={flatListRef}
            data={listRows}
            renderItem={renderPostItem}
            keyExtractor={keyExtractor}
            getItemType={getItemType}
            extraData={dataHash}
            ListHeaderComponent={headerComponent}
            ListHeaderComponentStyle={LIST_HEADER_STYLE}
            ListEmptyComponent={renderedEmptyComponent}
            ListFooterComponent={renderedFooterComponent}
            // The Bloom sticky section is the first data row. FlashList
            // keeps ListHeaderComponent outside the data index space.
            stickyHeaderIndices={
              listStickyHeaderComponent ? [listContentHeaderComponent ? 1 : 0] : undefined
            }
            stickyHeaderConfig={{ offset: headerDockInset }}
            scrollEnabled={scrollEnabled}
            {...(scrollEnabled === false
              ? { renderScrollComponent: NonScrollingScrollComponent }
              : {})}
            refreshControl={refreshControl}
            onEndReached={handleLoadMore}
            // TWO SCREENS of warning, not two thirds of one. The
            // threshold is in viewport lengths, and the next page
            // costs a round trip to us-west-2 — measured at ~600ms
            // from Europe, before the server does any work. At 0.7
            // the reader reached the end of the list while that
            // request was still in flight, every time they scrolled
            // with intent; the spinner they saw was the network, not
            // the feed.
            onEndReachedThreshold={2}
            onViewableItemsChanged={handleViewableItemsChanged}
            viewabilityConfig={IMPRESSION_VIEWABILITY_CONFIG}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            onScroll={ownsScroll ? screenScroll.onScroll : undefined}
            scrollEventThrottle={ownsScroll ? 16 : undefined}
            contentContainerStyle={listContentStyle}
            style={listStyle}
            // FlashList v2 perf levers. v2 auto-measures rows (no
            // estimatedItemSize) and recycles by `getItemType`; the v1/FlatList
            // props (maxToRenderPerBatch, windowSize, initialNumToRender,
            // updateCellsBatchingPeriod, removeClippedSubviews) and the
            // size-setting overrideItemLayout were no-ops here and have been
            // dropped. Cap the recycle pool so off-screen rows release memory
            // instead of accumulating during long sessions.
            drawDistance={FEED_DRAW_DISTANCE}
            maxItemsInRecyclePool={20}
          />
        </VideoViewabilityProvider>
      </View>
    </FeedErrorBoundary>
  );
};

const MemoizedFeed = memo(Feed, areFeedPropsEqual);
MemoizedFeed.displayName = 'Feed';
export default MemoizedFeed;
