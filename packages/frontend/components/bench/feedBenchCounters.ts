/**
 * The feed bench's work counters (`EXPO_PUBLIC_BLOOM_BENCH=1` builds only), so a scroll bench can
 * prove it did the work: an arm whose feed never moved, or drew fewer posts, is void, not faster.
 * Identical in every arm (TSX and `.bloom`); the counters are taken from TSX call sites and never
 * from inside the Bloom runtime, so they measure the same thing on both sides.
 *
 * - `rows`: feed `renderItem` calls; `postItem`: PostItem renders that got past its memo;
 * - `mounts` / `recycles`: PostItem instances created, and renders where a live instance took a
 *   different post (a FlashList cell recycled);
 * - `distinctPosts`: post ids drawn at least once; `liveAvatar`: LiveAvatar renders;
 * - `maxOffset` (dp) and `scrollReports`: the furthest offset the feed reported, and how often;
 * - `rowheight <kind>`: the laid-out height (dp) of a content-warning row (closed or open) and of a
 *   community-note card, per post, summarised as height x count;
 * - `fibers`: a census of the app's mounted React tree at the background transition (total
 *   fibers, function components, host components, and Bloom StateHosts, told by their props
 *   `host`/`out`/`states`/`palette` since release builds mangle names). It is reached through the
 *   feed container's host instance (`benchFeedRef`), never through the runtime.
 *
 * They are logged as `BLOOM_BENCH counters …` lines when the app goes to the background, next to
 * the heap probe (`feedBenchHeap`), so nothing is logged while frames are measured.
 */
import { useRef } from 'react';
import type { LayoutChangeEvent } from 'react-native';

const ON = process.env.EXPO_PUBLIC_BLOOM_BENCH === '1';

interface Counters {
  rows: number;
  postItem: number;
  mounts: number;
  recycles: number;
  liveAvatar: number;
  maxOffset: number;
  scrollReports: number;
  ids: Set<string>;
  heights: Map<string, Map<string, number>>;
}

const c: Counters = {
  rows: 0,
  postItem: 0,
  mounts: 0,
  recycles: 0,
  liveAvatar: 0,
  maxOffset: 0,
  scrollReports: 0,
  ids: new Set(),
  heights: new Map(),
};

export function benchCountRow(): void {
  if (ON) c.rows++;
}

export function benchCountLiveAvatar(): void {
  if (ON) c.liveAvatar++;
}

export function benchScrollOffset(offsetY: number): void {
  if (!ON) return;
  c.scrollReports++;
  if (offsetY > c.maxOffset) c.maxOffset = offsetY;
}

/** Called once per PostItem render: counts the render, the post drawn, and a recycled cell. */
export function useBenchPostItem(postId: string | undefined): void {
  const last = useRef<string | null | undefined>(null);
  if (!ON) return;
  c.postItem++;
  if (postId) c.ids.add(postId);
  if (last.current === null) c.mounts++;
  else if (last.current !== postId) c.recycles++;
  last.current = postId;
}

/** An `onLayout` that records the row's height for `kind` and `postId` (undefined off-bench). */
export function benchRowHeight(
  kind: string,
  postId: string | undefined,
): ((e: LayoutChangeEvent) => void) | undefined {
  if (!ON || !postId) return undefined;
  return (e) => {
    let byPost = c.heights.get(kind);
    if (!byPost) {
      byPost = new Map();
      c.heights.set(kind, byPost);
    }
    byPost.set(postId, Math.round(e.nativeEvent.layout.height * 10) / 10);
  };
}

type Fiber = {
  tag: number;
  type: unknown;
  memoizedProps: Record<string, unknown> | null;
  child: Fiber | null;
  sibling: Fiber | null;
  return: Fiber | null;
  stateNode: { current?: Fiber } | null;
};

let feedNode: { __internalInstanceHandle?: Fiber } | null = null;

/** The feed container's ref: the census starts from its host instance. */
export function benchFeedRef(node: unknown): void {
  if (ON && node) feedNode = node as { __internalInstanceHandle?: Fiber };
}

function census(): string {
  let f = feedNode?.__internalInstanceHandle;
  if (!f) return 'unavailable';
  while (f.return) f = f.return;
  const root = f.stateNode?.current ?? f;
  let total = 0;
  let fns = 0;
  let hosts = 0;
  let stateHosts = 0;
  const stack: Fiber[] = [root];
  while (stack.length > 0) {
    const n = stack.pop() as Fiber;
    total++;
    if (typeof n.type === 'function') {
      fns++;
      const p = n.memoizedProps;
      if (p && 'host' in p && 'out' in p && 'states' in p && 'palette' in p) stateHosts++;
    } else if (typeof n.type === 'string') hosts++;
    if (n.sibling) stack.push(n.sibling);
    if (n.child) stack.push(n.child);
  }
  return `total=${total} function=${fns} host=${hosts} stateHost=${stateHosts}`;
}

function log(): void {
  console.log(
    `BLOOM_BENCH counters rows=${c.rows} postItem=${c.postItem} mounts=${c.mounts} ` +
      `recycles=${c.recycles} distinctPosts=${c.ids.size} liveAvatar=${c.liveAvatar} ` +
      `maxOffset=${Math.round(c.maxOffset)} scrollReports=${c.scrollReports}`,
  );
  for (const [kind, byPost] of c.heights) {
    const tally = new Map<number, number>();
    for (const h of byPost.values()) tally.set(h, (tally.get(h) ?? 0) + 1);
    const parts = [...tally].sort((a, b) => a[0] - b[0]).map(([h, n]) => `${h}x${n}`);
    console.log(`BLOOM_BENCH rowheight ${kind} posts=${byPost.size} dp=${parts.join(',')}`);
  }
  try {
    console.log(`BLOOM_BENCH fibers ${census()}`);
  } catch (e) {
    console.log(`BLOOM_BENCH fibers error ${String(e)}`);
  }
}

export function installFeedBenchCounters(): void {
  setTimeout(() => {
    const { AppState } = require('react-native') as typeof import('react-native');
    AppState.addEventListener('change', (state) => {
      if (state === 'background') log();
    });
  }, 0);
}
