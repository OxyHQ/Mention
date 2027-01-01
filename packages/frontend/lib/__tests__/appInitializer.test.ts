import { Platform } from 'react-native';
import { AppInitializer } from '../appInitializer';

const mockSetHandler = jest.fn();
const mockSetChannel = jest.fn();
const mockGetPermissions = jest.fn();
const mockLoadMutedState = jest.fn();
const mockHideSplash = jest.fn();
const mockWarn = jest.fn();

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-splash-screen', () => ({ hideAsync: () => mockHideSplash() }));
const mockGetAllKeys = jest.fn();
const mockGetItem = jest.fn();
const mockMultiRemove = jest.fn();
jest.mock('@oxy.so/bloom/theme', () => ({ webLocalStorage: undefined }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: (key: string) => mockGetItem(key),
  getAllKeys: () => mockGetAllKeys(),
  multiRemove: (keys: string[]) => mockMultiRemove(keys),
}));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: (...args: unknown[]) => mockSetHandler(...args),
  setNotificationChannelAsync: (...args: unknown[]) => mockSetChannel(...args),
  getPermissionsAsync: (...args: unknown[]) => mockGetPermissions(...args),
  AndroidImportance: { MAX: 5 },
  AndroidNotificationVisibility: { PUBLIC: 1 },
}));
jest.mock('@/stores/videoMuteStore', () => ({
  useVideoMuteStore: { getState: () => ({ loadMutedState: () => mockLoadMutedState() }) },
}));
jest.mock('@oxy.so/core/logger', () => ({
  logger: { debug: jest.fn(), error: jest.fn(), warn: (...args: unknown[]) => mockWarn(...args) },
}));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Let all already-queued promise work run; do not depend on a microtask count. */
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  jest.clearAllMocks();
  (Platform as { OS: string }).OS = 'android';
  mockSetChannel.mockResolvedValue(undefined);
  mockGetPermissions.mockResolvedValue({ status: 'granted' });
  mockLoadMutedState.mockResolvedValue(undefined);
  mockGetItem.mockResolvedValue(null);
  mockHideSplash.mockResolvedValue(undefined);
});

it.each(['android', 'ios'])(
  'releases %s startup without an unused permission query',
  async (os) => {
    (Platform as { OS: string }).OS = os;
    // If the old permission call is restored, signal the test before returning a
    // never-settling promise. The race fails promptly instead of hanging Jest.
    const permissionCalled = deferred<'permission called'>();
    mockGetPermissions.mockImplementation(() => {
      permissionCalled.resolve('permission called');
      return new Promise(() => {});
    });
    const result = await Promise.race([
      AppInitializer.initializeApp(true),
      permissionCalled.promise,
    ]);
    expect(result).toEqual({ success: true });
    expect(mockSetHandler).toHaveBeenCalledTimes(1);
    expect(mockSetChannel).toHaveBeenCalledTimes(os === 'android' ? 1 : 0);
    expect(mockLoadMutedState).toHaveBeenCalledTimes(1);
    expect(mockGetPermissions).not.toHaveBeenCalled();
  },
);

it.each(['channel', 'mute'] as const)(
  'waits for %s readiness before resolving, and never releases the splash itself',
  async (last) => {
    const channel = deferred();
    const channelStarted = deferred();
    const mute = deferred();
    mockSetChannel.mockImplementation(() => {
      channelStarted.resolve();
      return channel.promise;
    });
    mockLoadMutedState.mockReturnValue(mute.promise);
    const initialization = AppInitializer.initializeApp(true);
    await channelStarted.promise;
    expect(mockSetHandler).toHaveBeenCalledTimes(1);
    expect(mockSetChannel).toHaveBeenCalledWith('default', expect.any(Object));
    expect(mockSetHandler.mock.invocationCallOrder[0]).toBeLessThan(
      mockSetChannel.mock.invocationCallOrder[0],
    );
    let settled = false;
    void initialization.then(() => {
      settled = true;
    });
    if (last === 'channel') mute.resolve();
    else channel.resolve();
    await nextTurn();
    expect(settled).toBe(false);
    if (last === 'channel') channel.resolve();
    else mute.resolve();
    await expect(initialization).resolves.toEqual({ success: true });
    // The route tree's first layout releases the splash (<NativeSplashRelease>);
    // settled startup tasks say nothing about whether anything was drawn.
    expect(mockHideSplash).not.toHaveBeenCalled();
  },
);

it('restores the native Home strip in parallel with mute before releasing the first route', async () => {
  const saved = deferred<string>();
  mockGetItem.mockReturnValue(saved.promise);
  const initialized = AppInitializer.initializeApp(true);
  const ready = jest.fn();
  void initialized.then(ready);
  await nextTurn();
  expect(mockLoadMutedState).toHaveBeenCalledTimes(1);
  expect(mockGetItem).toHaveBeenCalledWith('bloom.kv:mention.shell:tabsHidden');
  expect(ready).not.toHaveBeenCalled();
  saved.resolve('true');
  await expect(initialized).resolves.toEqual({ success: true });
});

it('does not start native notification setup or read the Home strip asynchronously on web', async () => {
  (Platform as { OS: string }).OS = 'web';
  await expect(AppInitializer.initializeApp(true)).resolves.toEqual({ success: true });
  expect(mockGetItem).not.toHaveBeenCalled();
  expect(mockSetHandler).not.toHaveBeenCalled();
  expect(mockSetChannel).not.toHaveBeenCalled();
  expect(mockGetPermissions).not.toHaveBeenCalled();
  expect(mockLoadMutedState).toHaveBeenCalledTimes(1);
});

it('reports and tolerates notification channel errors without skipping mute restoration', async () => {
  const error = new Error('channel failed');
  mockSetChannel.mockRejectedValue(error);
  await expect(AppInitializer.initializeApp(true)).resolves.toEqual({ success: true });
  expect(mockWarn).toHaveBeenCalledWith('Failed to set Android notification channel', { error });
  expect(mockLoadMutedState).toHaveBeenCalledTimes(1);
});

it('preserves the font gate and permits subsequent initializations', async () => {
  await expect(AppInitializer.initializeApp(false)).resolves.toMatchObject({ success: false });
  expect(mockSetHandler).not.toHaveBeenCalled();
  expect(mockLoadMutedState).not.toHaveBeenCalled();
  await expect(AppInitializer.initializeApp(true)).resolves.toEqual({ success: true });
  await expect(AppInitializer.initializeApp(true)).resolves.toEqual({ success: true });
  expect(mockSetHandler).toHaveBeenCalledTimes(2);
  expect(mockSetChannel).toHaveBeenCalledTimes(2);
  expect(mockLoadMutedState).toHaveBeenCalledTimes(2);
});

it('removes retired keys, including every viewer namespace of a retired cache', async () => {
  mockGetAllKeys.mockResolvedValue([
    '@mention_privacy_settings',
    '@mention_privacy_settings:v2:viewer-1',
    '@mention_external_embeds:v2:viewer-1',
  ]);
  mockMultiRemove.mockResolvedValue(undefined);

  AppInitializer.runDeferredMaintenance();
  await nextTurn();

  expect(mockMultiRemove).toHaveBeenCalledWith([
    'auto-translate-preference',
    '@mention_privacy_settings',
    '@mention_privacy_settings:v2:viewer-1',
  ]);
});
