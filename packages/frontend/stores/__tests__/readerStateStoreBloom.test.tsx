/**
 * The reader's state is `Sources/MentionReader/ReaderStateStore.bloom` (Android reads it too);
 * `stores/readerStateStore.ts` is its TS facade. These pin the store's own rules, read straight
 * from a fresh instance as Android reads it, and the facade's wiring.
 */
import TestRenderer, { act } from 'react-test-renderer';

import {
  dismissInterstitialItem,
  patchPostReader,
  readPostReader,
  resetReaderState,
  revealMedia,
  setReaderFlag,
  useDismissedInterstitialItems,
  useMediaRevealed,
  useReaderFlag,
  useReaderStateStore,
} from '../readerStateStore';

type Bloom = typeof import('@/Sources/MentionReader/ReaderStateStore.bloom');

function loadBloom(): Bloom {
  let bloom!: Bloom;
  jest.isolateModules(() => {
    bloom = jest.requireActual<Bloom>('@/Sources/MentionReader/ReaderStateStore.bloom');
  });
  return bloom;
}

beforeEach(() => {
  resetReaderState();
});

describe('ReaderStateStore.bloom on its own (as Android reads it)', () => {
  it('starts empty, and reads an untouched post as the empty entry', () => {
    const b = loadBloom();
    const store = b.ReaderStateStore$$shared;

    expect(store.posts).toEqual({});
    expect(store.flags).toEqual({});
    expect(store.epoch).toBe(0);
    expect(b.ReaderStateStore$entry(store, 'p')).toBe(b.ReaderStateStore$$emptyEntry);
  });

  it('keeps what was revealed, opened and expanded on one post together', () => {
    const b = loadBloom();
    const store = b.ReaderStateStore$$shared;

    b.ReaderStateStore$revealMedia(store, 'p', 'm1');
    b.ReaderStateStore$setContentWarningOpen(store, 'p', true);
    b.ReaderStateStore$setTextExpanded(store, 'p', true);
    b.ReaderStateStore$revealMedia(store, 'p', 'm2');

    expect(b.ReaderStateStore$entry(store, 'p')).toEqual({
      translation: undefined,
      contentWarningOpen: true,
      textExpanded: true,
      revealedMedia: { m1: true, m2: true },
    });
  });

  it('writes nothing for a post with no id', () => {
    const b = loadBloom();
    const store = b.ReaderStateStore$$shared;

    b.ReaderStateStore$revealMedia(store, '', 'm1');

    expect(store.posts).toEqual({});
  });

  it('evicts the oldest flag past the cap, and drops a flag turned off', () => {
    const b = loadBloom();
    const store = b.ReaderStateStore$$shared;

    for (let i = 0; i <= b.ReaderStateStore$$maxEntries; i += 1) {
      b.ReaderStateStore$setFlag(store, `f${i}`, true);
    }
    b.ReaderStateStore$toggleFlag(store, 'f5');

    expect(Object.keys(store.flags)).toHaveLength(b.ReaderStateStore$$maxEntries - 1);
    expect(b.ReaderStateStore$isFlagOn(store, 'f0')).toBe(false);
    expect(b.ReaderStateStore$isFlagOn(store, 'f1')).toBe(true);
    expect(b.ReaderStateStore$isFlagOn(store, 'f5')).toBe(false);
  });

  it('evicts by write order, not by key order, for numeric post ids', () => {
    const b = loadBloom();
    const store = b.ReaderStateStore$$shared;
    const max = b.ReaderStateStore$$maxEntries;

    // A JS object lists integer-like keys in numeric order; the cap must not follow it.
    for (let i = max; i >= 0; i -= 1) b.ReaderStateStore$setTextExpanded(store, String(i), true);

    expect(store.posts[String(max)]).toBeUndefined();
    expect(store.posts['0']).toBeDefined();
  });

  it('drops a write started for a previous viewer', () => {
    const b = loadBloom();
    const store = b.ReaderStateStore$$shared;
    const started = store.epoch;

    b.ReaderStateStore$reset(store);
    b.ReaderStateStore$setPost(store, 'p', b.ReaderStateStore$$emptyEntry, started);
    expect(store.posts).toEqual({});

    b.ReaderStateStore$setPost(store, 'p', b.ReaderStateStore$$emptyEntry, store.epoch);
    expect(Object.keys(store.posts)).toEqual(['p']);
  });

  it('tells readers of posts on a change, and of the dismissed cards by kind', () => {
    const b = loadBloom();
    const store = b.ReaderStateStore$$shared;
    const heardPosts = jest.fn();
    const heardCards = jest.fn();
    const stopPosts = store.$subscribe(['posts'], heardPosts);
    const stopCards = store.$subscribe(['dismissedInterstitialItems'], heardCards);

    b.ReaderStateStore$revealMedia(store, 'p', 'm');
    b.ReaderStateStore$dismissInterstitialItem(store, 'suggestedUsers', 'a');
    b.ReaderStateStore$dismissInterstitialItem(store, 'suggestedUsers', 'b');
    stopPosts();
    stopCards();

    expect(heardPosts).toHaveBeenCalledTimes(1);
    expect(heardCards).toHaveBeenCalledTimes(2);
    expect([...b.ReaderStateStore$dismissed(store, 'suggestedUsers')]).toEqual(['a', 'b']);
    expect(b.ReaderStateStore$dismissed(store, 'other').size).toBe(0);
  });
});

describe('the TS facade', () => {
  it('reads and writes the one shared store', () => {
    revealMedia('p', 'm');
    patchPostReader('p', (entry) => ({ ...entry, contentWarningOpen: true }));

    expect(readPostReader('p')).toEqual(
      expect.objectContaining({ contentWarningOpen: true, revealedMedia: { m: true } }),
    );
  });

  it('re-renders a row only for its own post, flag and band', () => {
    const seen: { media: boolean; flag: [boolean, () => void]; cards: ReadonlySet<string> }[] = [];
    function Row() {
      seen.push({
        media: useMediaRevealed('p', 'm'),
        flag: useReaderFlag('notification-group:g'),
        cards: useDismissedInterstitialItems('suggestedUsers'),
      });
      return null;
    }
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<Row />);
    });
    const draws = seen.length;
    const firstCards = seen[draws - 1].cards;

    act(() => revealMedia('other', 'm'));
    expect(seen).toHaveLength(draws);

    act(() => revealMedia('p', 'm'));
    act(() => seen[seen.length - 1].flag[1]());
    act(() => dismissInterstitialItem('suggestedUsers', 'x'));

    const last = seen[seen.length - 1];
    expect(last.media).toBe(true);
    expect(last.flag[0]).toBe(true);
    expect(last.cards).not.toBe(firstCards);
    expect(last.cards.has('x')).toBe(true);
    act(() => renderer.unmount());
  });

  it('keeps one state object until a field changes', () => {
    const first = useReaderStateStore.getState();
    expect(useReaderStateStore.getState()).toBe(first);

    setReaderFlag('community-note:n', true);

    expect(useReaderStateStore.getState()).not.toBe(first);
    expect(useReaderStateStore.getState().flags['community-note:n']).toBe(true);
  });
});
