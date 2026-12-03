import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { FeedInterstitialKind } from '@mention/shared-types';
import {
  ReaderStateStore$$emptyEntry,
  ReaderStateStore$$maxEntries,
  ReaderStateStore$$noTranslation,
  ReaderStateStore$$shared as store,
  ReaderStateStore$dismissInterstitialItem,
  ReaderStateStore$entry,
  ReaderStateStore$reset,
  ReaderStateStore$revealMedia,
  ReaderStateStore$setFlag,
  ReaderStateStore$setPost,
  ReaderStateStore$toggleFlag,
} from '@/Sources/MentionReader/ReaderStateStore.bloom';
import { observableStore } from '@/lib/observableStore';
import { isMediaConcealed, type WarnablePost } from '@/utils/postWarning';

/**
 * What the reader did to things on screen this session — a post they
 * translated, a content warning they opened, a sensitive image they revealed, a
 * long post they expanded, a notification group they opened, a suggestion card
 * they dismissed.
 *
 * WHY THIS IS NOT COMPONENT STATE. Every surface that shows these things is a
 * virtualized list. Native feeds are FlashList, which RECYCLES a cell: the same
 * component instance is handed a different post, so a `useState` there either
 * leaks into that other post or — stamped with the id it was made for — is
 * simply ignored. The web feed unmounts a row that leaves the window, so its
 * state is gone. Either way a reader who translated a post, scrolled on and
 * came back found it in the original language again. The answer belongs to the
 * POST (or notification, or card), not to whichever row happens to draw it, so
 * it lives here, keyed by that id, and outlives every row.
 *
 * Per post rather than per row also means the same post reads the same
 * everywhere it appears — the feed, a quote of it, its detail screen.
 *
 * In memory for the session and nothing more: a machine translation the reader
 * asked for is cached server-side and served on the next hydration anyway.
 * Bounded, oldest first, and cleared on an account switch.
 */

/** The reader's override of the rendition the server served for one post. */
export interface PostTranslationState {
  /** The language the reader picked; `undefined` is the server's own choice. */
  selectedTag: string | undefined;
  /** Machine bodies fetched this session, keyed by their canonical tag. */
  fetchedBodies: Readonly<Record<string, string>>;
  isTranslating: boolean;
}

export interface PostReaderEntry {
  translation?: PostTranslationState;
  contentWarningOpen?: boolean;
  textExpanded?: boolean;
  /** Sensitive media the reader chose to see, by media id. */
  revealedMedia?: Readonly<Record<string, boolean>>;
}

/** The state as TS reads it: `ReaderStateStore.shared`'s fields, as plain records. */
interface ReaderState {
  posts: Readonly<Record<string, PostReaderEntry>>;
  /** On/off answers about things that are not posts — see {@link readerKeys}. */
  flags: Readonly<Record<string, boolean>>;
  /** Suggestion cards the reader dismissed, per interstitial band kind. */
  dismissedInterstitialItems: Readonly<Record<string, ReadonlySet<string>>>;
}

/*
 * The rules (the cap, oldest first; the epoch that drops a previous viewer's late writes; flags
 * held only while on) live in `Sources/MentionReader/ReaderStateStore.bloom`, the store `.bloom`
 * readers and Android read directly. This file keeps the TS API every row already uses.
 */

/** Enough for a long session of scrolling; each entry is a few small fields. */
export const MAX_READER_ENTRIES: number = ReaderStateStore$$maxEntries;

const EMPTY_ENTRY: PostReaderEntry = ReaderStateStore$$emptyEntry;

export const NO_TRANSLATION: PostTranslationState = ReaderStateStore$$noTranslation;

/**
 * Every flag key, built in one place so no two features can collide and no
 * caller hand-writes a key string.
 */
export const readerKeys = {
  notificationGroup: (id: string) => `notification-group:${id}`,
  communityNote: (id: string) => `community-note:${id}`,
} as const;

const NO_DISMISSED_ITEMS: ReadonlySet<string> = new Set();

export const useReaderStateStore = observableStore<typeof store, ReaderState>(
  store,
  ['posts', 'flags', 'dismissedInterstitialItems'],
  () => ({
    posts: store.posts,
    flags: store.flags,
    dismissedInterstitialItems: store.dismissedInterstitialItems,
  }),
);

/**
 * Bumped on every reset. An async write (a translation landing) captures it at
 * the start and is dropped if the viewer changed in between.
 */
export function currentReaderEpoch(): number {
  return store.epoch;
}

/** One post's entry, read once (not subscribed to). */
export function readPostReader(postId: string): PostReaderEntry {
  return ReaderStateStore$entry(store, postId);
}

/**
 * Merge `patch` into one post's entry; a row with no post id yet writes
 * nothing. `epoch`, when given, is the
 * {@link currentReaderEpoch} the write was started under — a write from a
 * previous viewer is dropped.
 */
export function patchPostReader(
  postId: string | undefined,
  patch: (entry: PostReaderEntry) => PostReaderEntry,
  epoch?: number,
): void {
  if (!postId || (epoch !== undefined && epoch !== store.epoch)) return;
  const next = patch(ReaderStateStore$entry(store, postId));
  ReaderStateStore$setPost(
    store,
    postId,
    {
      translation: next.translation,
      contentWarningOpen: next.contentWarningOpen,
      textExpanded: next.textExpanded,
      revealedMedia: next.revealedMedia,
    },
    epoch,
  );
}

/** Merge into one post's translation override (see {@link patchPostReader}). */
export function patchPostTranslation(
  postId: string | undefined,
  patch: (translation: PostTranslationState) => Partial<PostTranslationState>,
  epoch?: number,
): void {
  patchPostReader(
    postId,
    (entry) => {
      const translation = entry.translation ?? NO_TRANSLATION;
      return { ...entry, translation: { ...translation, ...patch(translation) } };
    },
    epoch,
  );
}

export function setReaderFlag(key: string, on: boolean): void {
  ReaderStateStore$setFlag(store, key, on);
}

export function resetReaderState(): void {
  ReaderStateStore$reset(store);
}

/**
 * A read of the store in ONE hook slot. Zustand's own hook adds a
 * `useDebugValue` slot to every call, and these reads sit in feed rows, whose
 * hook count is a gated budget (`Feed/__perf__/budgets.json`). `select` returns
 * a primitive or an object held in the state, so the snapshot is stable.
 */
function useReaderSelect<T>(select: (state: ReaderState) => T): T {
  const getSnapshot = () => select(useReaderStateStore.getState());
  return useSyncExternalStore(useReaderStateStore.subscribe, getSnapshot, getSnapshot);
}

/**
 * One value read from one post's entry. `select` must return something stable
 * (a primitive, or an object held in the entry) so a write to another post, or
 * to another field of this one, does not re-render the caller.
 */
export function usePostReader<T>(
  postId: string | undefined,
  select: (entry: PostReaderEntry) => T,
): T {
  return useReaderSelect((state) =>
    select((postId ? state.posts[postId] : undefined) ?? EMPTY_ENTRY),
  );
}

/** Whether the reader revealed one sensitive media item of a post. */
export function useMediaRevealed(
  postId: string | undefined,
  mediaKey: string | undefined,
): boolean {
  return usePostReader(postId, (entry) =>
    mediaKey ? entry.revealedMedia?.[mediaKey] === true : false,
  );
}

/** Whether a warned post's media item is still covered for this reader. */
export function useMediaConcealed(post: WarnablePost & { id: string }, mediaKey: string): boolean {
  return useReaderSelect((state) => isMediaConcealed(post, mediaKey, state.posts[post.id]));
}

/**
 * The posts of a list whose media, at the key `mediaKeyOf` names, is still
 * covered for this reader. The snapshot is one string, so a reader write that
 * changes none of them does not re-render the caller.
 */
export function useConcealedPostIds<T extends WarnablePost & { id: string }>(
  posts: readonly T[],
  mediaKeyOf: (post: T) => string,
): ReadonlySet<string> {
  const joined = useReaderSelect((state) =>
    JSON.stringify(
      posts
        .filter((post) => isMediaConcealed(post, mediaKeyOf(post), state.posts[post.id]))
        .map((post) => post.id),
    ),
  );
  return useMemo(() => new Set<string>(JSON.parse(joined) as string[]), [joined]);
}

export function revealMedia(postId: string | undefined, mediaKey: string): void {
  if (postId) ReaderStateStore$revealMedia(store, postId, mediaKey);
}

/** One flag and its toggle. An undefined key reads off and does not write. */
export function useReaderFlag(key: string | undefined): [boolean, () => void] {
  const on = useReaderSelect((state) => (key ? state.flags[key] === true : false));
  const toggle = useCallback(() => {
    if (key) ReaderStateStore$toggleFlag(store, key);
  }, [key]);
  return [on, toggle];
}

/**
 * The cards of one interstitial band kind the reader dismissed. Held by the
 * kind, not the band: a band is a feed row, recycled or unmounted on scroll,
 * and a band-held set brought every dismissed card back when the reader
 * scrolled away and returned.
 */
export function useDismissedInterstitialItems(kind: FeedInterstitialKind): ReadonlySet<string> {
  return useReaderSelect((state) => state.dismissedInterstitialItems[kind] ?? NO_DISMISSED_ITEMS);
}

export function dismissInterstitialItem(kind: FeedInterstitialKind, itemId: string): void {
  ReaderStateStore$dismissInterstitialItem(store, kind, itemId);
}
