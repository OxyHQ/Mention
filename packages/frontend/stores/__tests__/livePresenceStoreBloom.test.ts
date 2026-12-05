/**
 * Live presence is `Sources/MentionLive/LivePresenceStore.bloom` (Android reads it too);
 * `stores/livePresenceStore.ts` is its TS facade. These pin the store's own rules on a fresh
 * instance, as Android starts it. The facade's per-key notifications are in livePresenceStore.test.
 */

type Bloom = typeof import('@/Sources/MentionLive/LivePresenceStore.bloom');

function loadBloom(): Bloom {
  let bloom!: Bloom;
  jest.isolateModules(() => {
    bloom = jest.requireActual<Bloom>('@/Sources/MentionLive/LivePresenceStore.bloom');
  });
  return bloom;
}

describe('LivePresenceStore (.bloom)', () => {
  it('starts with nobody live and no demand', () => {
    const { LivePresenceStore$$shared: store, LivePresenceStore$roomId } = loadBloom();
    expect(LivePresenceStore$roomId(store, 'a')).toBeUndefined();
    expect(store.rooms).toEqual({});
    expect(store.hasDemand).toBe(false);
  });

  it('keeps rows with both ids and returns who changed', () => {
    const {
      LivePresenceStore$$shared: store,
      LivePresenceStore$setRooms,
      LivePresenceStore$roomId,
    } = loadBloom();
    const changed = LivePresenceStore$setRooms(store, [
      { userId: 'a', roomId: 'r1' },
      { userId: 'b', roomId: undefined },
      { userId: undefined, roomId: 'r2' },
      { userId: '', roomId: 'r3' },
    ]);
    expect(changed).toEqual(['a']);
    expect(LivePresenceStore$roomId(store, 'a')).toBe('r1');
    expect(store.rooms).toEqual({ a: 'r1' });

    expect(
      [
        ...LivePresenceStore$setRooms(store, [
          { userId: 'a', roomId: 'r9' },
          { userId: 'c', roomId: 'r1' },
        ]),
      ].sort(),
    ).toEqual(['a', 'c']);
    expect(LivePresenceStore$setRooms(store, [{ userId: 'c', roomId: 'r1' }])).toEqual(['a']);
  });

  it('writes nothing when no room changed, and reset empties it', () => {
    const {
      LivePresenceStore$$shared: store,
      LivePresenceStore$setRooms,
      LivePresenceStore$reset,
    } = loadBloom();
    LivePresenceStore$setRooms(store, [{ userId: 'a', roomId: 'r1' }]);
    const rooms = jest.fn();
    store.$subscribe(['rooms'], rooms);
    expect(LivePresenceStore$setRooms(store, [{ userId: 'a', roomId: 'r1' }])).toEqual([]);
    expect(rooms).not.toHaveBeenCalled();
    expect(LivePresenceStore$reset(store)).toEqual(['a']);
    expect(rooms).toHaveBeenCalledTimes(1);
    expect(store.rooms).toEqual({});
  });

  it('has demand from the first reader until the last one leaves, flipping only then', () => {
    const {
      LivePresenceStore$$shared: store,
      LivePresenceStore$addReader,
      LivePresenceStore$removeReader,
    } = loadBloom();
    const demand = jest.fn();
    store.$subscribe(['hasDemand'], demand);
    LivePresenceStore$addReader(store);
    LivePresenceStore$addReader(store);
    expect(store.hasDemand).toBe(true);
    LivePresenceStore$removeReader(store);
    expect(store.hasDemand).toBe(true);
    LivePresenceStore$removeReader(store);
    expect(store.hasDemand).toBe(false);
    expect(demand).toHaveBeenCalledTimes(2);
    LivePresenceStore$removeReader(store);
    expect(store.hasDemand).toBe(false);
    expect(demand).toHaveBeenCalledTimes(2);
  });
});
