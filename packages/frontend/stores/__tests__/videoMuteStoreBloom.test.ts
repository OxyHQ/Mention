/**
 * The video sound store is `Sources/MentionMedia/VideoMuteStore.bloom` (Android reads it too);
 * `stores/videoMuteStore.ts` is its TS facade. These pin the store's own rules, with no browser and
 * no storage behind it (as on Android before its host sets them), and the facade's wiring.
 */

type Bloom = typeof import('@/Sources/MentionMedia/VideoMuteStore.bloom');
type Facade = typeof import('../videoMuteStore');

const mockStorage = new Map<string, unknown>();
const mockStorageGet = jest.fn(async (key: string) =>
  mockStorage.has(key) ? mockStorage.get(key) : null,
);
const mockLoggerError = jest.fn();

const mockPlatform = { OS: 'web' };
// The real module, with only `Platform.OS` stood in: the `.bloom` store's runtime needs the rest.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const platform = new Proxy(actual.Platform, {
    get: (target, key) => (key === 'OS' ? mockPlatform.OS : target[key]),
  });
  return new Proxy(actual, {
    get: (target, key) => (key === 'Platform' ? platform : target[key]),
  });
});
jest.mock('../../utils/storage', () => ({
  Storage: {
    get: (key: string) => mockStorageGet(key),
    set: async (key: string, value: unknown) => {
      mockStorage.set(key, value);
    },
  },
}));
jest.mock('@oxy.so/core/logger', () => ({
  logger: { error: (...args: unknown[]) => mockLoggerError(...args) },
}));

const KEY = 'pref:global:videoMuted';

function loadBloom(): Bloom {
  let bloom!: Bloom;
  jest.isolateModules(() => {
    bloom = jest.requireActual<Bloom>('@/Sources/MentionMedia/VideoMuteStore.bloom');
  });
  return bloom;
}

function loadFacade(): { facade: Facade; bloom: Bloom } {
  let facade!: Facade;
  let bloom!: Bloom;
  jest.isolateModules(() => {
    facade = jest.requireActual<Facade>('../videoMuteStore');
    bloom = jest.requireActual<Bloom>('@/Sources/MentionMedia/VideoMuteStore.bloom');
  });
  return { facade, bloom };
}

beforeEach(() => {
  mockStorage.clear();
  mockStorageGet.mockReset();
  mockStorageGet.mockImplementation(async (key: string) =>
    mockStorage.has(key) ? mockStorage.get(key) : null,
  );
  mockLoggerError.mockReset();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userActivation: { hasBeenActive: true } },
  });
});

describe('VideoMuteStore.bloom with nothing set (Android before its host)', () => {
  it('plays with sound, and loads to the default', async () => {
    const b = loadBloom();
    const store = b.VideoMuteStore$$shared;
    expect(store.isMuted).toBe(false);
    expect(store.isLoading).toBe(true);

    await b.VideoMuteStore$load(store);

    expect(store.isMuted).toBe(false);
    expect(store.isLoading).toBe(false);
  });

  it('toggles, with no saver to call', async () => {
    const b = loadBloom();
    const store = b.VideoMuteStore$$shared;

    await b.VideoMuteStore$toggleMuted(store);
    expect(store.isMuted).toBe(true);
    await b.VideoMuteStore$toggleMuted(store);
    expect(store.isMuted).toBe(false);
  });

  // 8a release build, 12-03: the app's boot load (appInitializer) was still reading storage when
  // the first mute press landed; the read then wrote the old choice over the press.
  it('a choice made while a load reads wins over what the read returns', async () => {
    const b = loadBloom();
    const store = b.VideoMuteStore$$shared;
    const reads: ((saved: boolean | undefined) => void)[] = [];
    const failures: ((error: Error) => void)[] = [];
    store.reader = () =>
      new Promise<boolean | undefined>((resolve, reject) => {
        reads.push(resolve);
        failures.push(reject);
      });

    const boot = b.VideoMuteStore$load(store);
    await b.VideoMuteStore$toggleMuted(store);
    expect(store.isMuted).toBe(true);
    reads[0](undefined);
    await boot;
    expect(store.isMuted).toBe(true);
    expect(store.isLoading).toBe(false);

    const failing = b.VideoMuteStore$load(store);
    await b.VideoMuteStore$setMuted(store, false);
    failures[1](new Error('storage gone'));
    await failing;
    expect(store.isMuted).toBe(false);

    // With no choice in between, the read still decides.
    const later = b.VideoMuteStore$load(store);
    reads[2](true);
    await later;
    expect(store.isMuted).toBe(true);
  });

  it('a default set after the load does not override the loaded choice', async () => {
    const b = loadBloom();
    const store = b.VideoMuteStore$$shared;
    store.reader = async () => false;
    await b.VideoMuteStore$load(store);

    b.VideoMuteStore$applyDefault(store, true);

    expect(store.isMuted).toBe(false);
    expect(store.mutedByDefault).toBe(true);
  });

  it('a refused unmute stays muted and saves nothing', async () => {
    const b = loadBloom();
    const store = b.VideoMuteStore$$shared;
    const saved: boolean[] = [];
    store.saver = async (muted: boolean) => {
      saved.push(muted);
    };
    store.mayPlayWithSound = () => false;

    await b.VideoMuteStore$setMuted(store, false);
    await b.VideoMuteStore$setMuted(store, true);

    expect(store.isMuted).toBe(true);
    expect(saved).toEqual([true]);
  });

  it('tells readers of isMuted, and only on a change', async () => {
    const b = loadBloom();
    const store = b.VideoMuteStore$$shared;
    const heard = jest.fn();
    const stop = store.$subscribe(['isMuted'], heard);

    await b.VideoMuteStore$setMuted(store, true);
    await b.VideoMuteStore$setMuted(store, true);
    stop();
    await b.VideoMuteStore$setMuted(store, false);

    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('the TS facade', () => {
  it('starts muted on web, before and after a load with nothing saved', async () => {
    const { facade } = loadFacade();
    expect(facade.useVideoMuteStore.getState().isMuted).toBe(true);

    await facade.useVideoMuteStore.getState().loadMutedState();

    expect(facade.useVideoMuteStore.getState()).toMatchObject({ isMuted: true, isLoading: false });
  });

  it('a failed read logs, and falls back to the default', async () => {
    const { facade } = loadFacade();
    mockStorageGet.mockRejectedValueOnce(new Error('storage down'));

    await facade.useVideoMuteStore.getState().loadMutedState();

    expect(facade.useVideoMuteStore.getState()).toMatchObject({ isMuted: true, isLoading: false });
    expect(mockLoggerError).toHaveBeenCalledWith('Failed to load muted state', expect.any(Error));
  });

  it('writes reach the .bloom store, and the saved choice', async () => {
    const { facade, bloom } = loadFacade();

    await facade.useVideoMuteStore.getState().setMuted(false);

    expect(bloom.VideoMuteStore$$shared.isMuted).toBe(false);
    expect(mockStorage.get(KEY)).toBe(false);
  });

  it('keeps one state object until a field changes', async () => {
    const { facade } = loadFacade();
    const first = facade.useVideoMuteStore.getState();
    expect(facade.useVideoMuteStore.getState()).toBe(first);

    await first.toggleMuted();

    expect(facade.useVideoMuteStore.getState()).not.toBe(first);
    expect(facade.useVideoMuteStore.getState().setMuted).toBe(first.setMuted);
  });
});
