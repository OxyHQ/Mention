/**
 * The feeds' session state is `Sources/MentionFeedSession/FeedSessionStore.bloom` (Android reads it
 * too); `stores/feedScrollStore.ts` is its TS facade. These pin the store's own rules on a fresh
 * instance (as Android starts it) and the facade's wiring to the shared one.
 */

type Bloom = typeof import('@/Sources/MentionFeedSession/FeedSessionStore.bloom');

import {
  advanceLocalPostRevision,
  clearFeedScrollOffsets,
  getFeedScrollOffset,
  getLocalPostRevision,
  setFeedScrollOffset,
  subscribeToLocalPostRevision,
} from '../feedScrollStore';

function loadBloom(): Bloom {
  let bloom!: Bloom;
  jest.isolateModules(() => {
    bloom = jest.requireActual<Bloom>('@/Sources/MentionFeedSession/FeedSessionStore.bloom');
  });
  return bloom;
}

afterEach(() => {
  clearFeedScrollOffsets();
});

describe('FeedSessionStore (.bloom)', () => {
  it('starts with no offsets and revision 0', () => {
    const { FeedSessionStore$$shared: store, FeedSessionStore$offset } = loadBloom();
    expect(FeedSessionStore$offset(store, 'home')).toBe(0);
    expect(store.localPostRevision).toBe(0);
  });

  it('keeps one offset per feed, never below 0, and clears them all', () => {
    const {
      FeedSessionStore$$shared: store,
      FeedSessionStore$offset,
      FeedSessionStore$setOffset,
      FeedSessionStore$clearOffsets,
    } = loadBloom();
    FeedSessionStore$setOffset(store, 'home', 420);
    FeedSessionStore$setOffset(store, 'profile:1', -30);
    expect(FeedSessionStore$offset(store, 'home')).toBe(420);
    expect(FeedSessionStore$offset(store, 'profile:1')).toBe(0);
    FeedSessionStore$clearOffsets(store);
    expect(FeedSessionStore$offset(store, 'home')).toBe(0);
  });

  it('tells no one about an offset, and tells revision readers about a new post', () => {
    const {
      FeedSessionStore$$shared: store,
      FeedSessionStore$setOffset,
      FeedSessionStore$advanceLocalPostRevision,
    } = loadBloom();
    const revision = jest.fn();
    store.$subscribe(['localPostRevision'], revision);
    FeedSessionStore$setOffset(store, 'home', 10);
    expect(revision).not.toHaveBeenCalled();
    FeedSessionStore$advanceLocalPostRevision(store);
    FeedSessionStore$advanceLocalPostRevision(store);
    expect(revision).toHaveBeenCalledTimes(2);
    expect(store.localPostRevision).toBe(2);
  });
});

describe('feedScrollStore (the TS facade)', () => {
  it('reads and writes the shared store', () => {
    setFeedScrollOffset('home', 120.5);
    expect(getFeedScrollOffset('home')).toBe(120.5);
    expect(getFeedScrollOffset('other')).toBe(0);
    clearFeedScrollOffsets();
    expect(getFeedScrollOffset('home')).toBe(0);
  });

  it('advances the revision and tells subscribers until they leave', () => {
    const before = getLocalPostRevision();
    const listener = jest.fn();
    const unsubscribe = subscribeToLocalPostRevision(listener);
    advanceLocalPostRevision();
    expect(getLocalPostRevision()).toBe(before + 1);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    advanceLocalPostRevision();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
