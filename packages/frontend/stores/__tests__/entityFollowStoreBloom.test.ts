/**
 * The entity-follow store is `Sources/MentionFollows/EntityFollowStore.bloom` (Android reads it
 * too); `stores/entityFollowStore.ts` is its TS facade. These pin the store's own rules with no
 * server behind it (as on Android before its host sets one), and the facade's wiring.
 */

type Bloom = typeof import('@/Sources/MentionFollows/EntityFollowStore.bloom');

const mockGetStatus = jest.fn();
const mockFollow = jest.fn();
const mockUnfollow = jest.fn();
const mockWarn = jest.fn();

jest.mock('@/services/entityFollowService', () => ({
  entityFollowService: {
    getStatus: (...args: unknown[]) => mockGetStatus(...args),
    follow: (...args: unknown[]) => mockFollow(...args),
    unfollow: (...args: unknown[]) => mockUnfollow(...args),
  },
}));
jest.mock('@oxy.so/core/logger', () => ({
  ...jest.requireActual('@oxy.so/core/logger'),
  logger: { warn: (...args: unknown[]) => mockWarn(...args) },
}));

import { useEntityFollowStore } from '../entityFollowStore';

function loadBloom(): Bloom {
  let bloom!: Bloom;
  jest.isolateModules(() => {
    bloom = jest.requireActual<Bloom>('@/Sources/MentionFollows/EntityFollowStore.bloom');
  });
  return bloom;
}

beforeEach(() => {
  for (const mock of [mockGetStatus, mockFollow, mockUnfollow, mockWarn]) mock.mockReset();
  useEntityFollowStore.getState().reset();
});

describe('EntityFollowStore.bloom with no server (Android before its host)', () => {
  it('reads nothing, and toggles locally', async () => {
    const b = loadBloom();
    const store = b.EntityFollowStore$$shared;

    await b.EntityFollowStore$fetchStatus(store, 'hashtag', 'bloom');
    expect(store.following['hashtag:bloom']).toBeUndefined();
    expect(store.loading['hashtag:bloom']).toBeUndefined();

    await b.EntityFollowStore$toggleFollow(store, 'hashtag', 'bloom');
    expect(store.following['hashtag:bloom']).toBe(true);
    expect(store.loading['hashtag:bloom']).toBe(false);
  });

  it('keys an entity by its type and id', () => {
    const b = loadBloom();
    expect(b.EntityFollowStore$$key('list', 'abc')).toBe('list:abc');
  });

  it('tells readers of following on a change, and on a reset', async () => {
    const b = loadBloom();
    const store = b.EntityFollowStore$$shared;
    const heard = jest.fn();
    const stop = store.$subscribe(['following'], heard);

    b.EntityFollowStore$setStatus(store, 'list', 'a', true);
    b.EntityFollowStore$reset(store);
    stop();
    b.EntityFollowStore$setStatus(store, 'list', 'a', true);

    expect(heard).toHaveBeenCalledTimes(2);
  });
});

describe('the TS facade', () => {
  it('reads an entity once, then knows it', async () => {
    mockGetStatus.mockResolvedValue(true);
    const { fetchStatus } = useEntityFollowStore.getState();

    await fetchStatus('hashtag', 'news');
    await fetchStatus('hashtag', 'news');

    expect(mockGetStatus).toHaveBeenCalledTimes(1);
    expect(mockGetStatus).toHaveBeenCalledWith('hashtag', 'news');
    expect(useEntityFollowStore.getState().following).toEqual({ 'hashtag:news': true });
    expect(useEntityFollowStore.getState().loading).toEqual({ 'hashtag:news': false });
  });

  it('does not read again while a read is in flight', async () => {
    let finish!: (value: boolean) => void;
    mockGetStatus.mockReturnValueOnce(new Promise<boolean>((resolve) => (finish = resolve)));
    const { fetchStatus } = useEntityFollowStore.getState();

    const first = fetchStatus('list', 'l1');
    expect(useEntityFollowStore.getState().loading['list:l1']).toBe(true);
    await fetchStatus('list', 'l1');
    finish(false);
    await first;

    expect(mockGetStatus).toHaveBeenCalledTimes(1);
    expect(useEntityFollowStore.getState().following['list:l1']).toBe(false);
  });

  it('follows at once, and calls follow or unfollow by the current state', async () => {
    mockFollow.mockResolvedValue(undefined);
    mockUnfollow.mockResolvedValue(undefined);
    const { toggleFollow } = useEntityFollowStore.getState();

    const pending = toggleFollow('hashtag', 'x');
    expect(useEntityFollowStore.getState().following['hashtag:x']).toBe(true);
    await pending;
    await toggleFollow('hashtag', 'x');

    expect(mockFollow).toHaveBeenCalledWith('hashtag', 'x');
    expect(mockUnfollow).toHaveBeenCalledWith('hashtag', 'x');
    expect(useEntityFollowStore.getState().following['hashtag:x']).toBe(false);
  });

  it('puts a refused follow back, and logs it with the entity', async () => {
    const error = new Error('refused');
    mockFollow.mockRejectedValueOnce(error);

    await useEntityFollowStore.getState().toggleFollow('list', 'l2');

    expect(useEntityFollowStore.getState().following['list:l2']).toBe(false);
    expect(useEntityFollowStore.getState().loading['list:l2']).toBe(false);
    expect(mockWarn).toHaveBeenCalledWith('Failed to toggle entity follow', {
      error,
      entityType: 'list',
      entityId: 'l2',
    });
  });

  it('a failed read logs, and leaves the entity unknown', async () => {
    mockGetStatus.mockRejectedValueOnce(new Error('offline'));

    await useEntityFollowStore.getState().fetchStatus('hashtag', 'y');

    expect(useEntityFollowStore.getState().following['hashtag:y']).toBeUndefined();
    expect(useEntityFollowStore.getState().loading['hashtag:y']).toBe(false);
    expect(mockWarn).toHaveBeenCalledWith(
      'Failed to load entity follow status',
      expect.objectContaining({ entityType: 'hashtag', entityId: 'y' }),
    );
  });

  it('keeps one state object until a field changes', () => {
    const first = useEntityFollowStore.getState();
    expect(useEntityFollowStore.getState()).toBe(first);

    first.setStatus('list', 'z', true);

    expect(useEntityFollowStore.getState()).not.toBe(first);
    expect(useEntityFollowStore.getState().reset).toBe(first.reset);
  });
});
