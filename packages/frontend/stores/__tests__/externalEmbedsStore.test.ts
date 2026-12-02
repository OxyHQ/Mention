import { createElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
// The app's own copy, for the hook (React is the test's); the store tests load fresh ones.
import {
  useExternalEmbedsStore as appStore,
  useHydrateExternalEmbeds,
} from '@/stores/externalEmbedsStore';

/**
 * The external media choices: `Sources/MentionSettings/ExternalEmbedsStore.bloom`, the one store,
 * behind its TS facade. Each store test loads a fresh copy of both (`jest.isolateModules`).
 */

const mockStorage = new Map<string, string>();
const mockGetItem = jest.fn(async (key: string) => mockStorage.get(key) ?? null);
const mockSetItem = jest.fn(async (key: string, value: string) => {
  mockStorage.set(key, value);
});
const mockRemoveItem = jest.fn(async (key: string) => {
  mockStorage.delete(key);
});
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: (key: string) => mockGetItem(key),
    setItem: (key: string, value: string) => mockSetItem(key, value),
    removeItem: (key: string) => mockRemoveItem(key),
  },
}));

const mockFetchViewerSettings = jest.fn();
const mockSaveViewerSettings = jest.fn();
jest.mock('@/lib/viewerSettings', () => ({
  fetchViewerSettings: (viewerId: unknown) => mockFetchViewerSettings(viewerId),
  saveViewerSettings: (viewerId: unknown, patch: unknown) =>
    mockSaveViewerSettings(viewerId, patch),
}));

const mockLogError = jest.fn();
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), error: (...args: unknown[]) => mockLogError(...args) }),
}));

const mockUseAuth = jest.fn();
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockUseAuth() }));

type Facade = typeof import('@/stores/externalEmbedsStore');

/** A fresh store and facade. */
function loadFacade(): Facade {
  let facade: Facade | undefined;
  jest.isolateModules(() => {
    facade = require('@/stores/externalEmbedsStore');
  });
  return facade as Facade;
}

/** Queued storage work has settled. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const CACHE = '@mention_external_embeds:v2';

beforeEach(() => {
  jest.clearAllMocks();
  mockStorage.clear();
  // Also drops values a test queued and did not use.
  mockFetchViewerSettings.mockReset();
  mockSaveViewerSettings.mockReset();
  mockFetchViewerSettings.mockResolvedValue({});
  mockSaveViewerSettings.mockResolvedValue({});
});

describe('useExternalEmbedsStore', () => {
  it('draws the cached choices, then the server’s, and caches the server’s', async () => {
    mockStorage.set(`${CACHE}:viewer-a`, JSON.stringify({ youtube: 'hide' }));
    const server = deferred<unknown>();
    mockFetchViewerSettings.mockReturnValueOnce(server.promise);
    const { useExternalEmbedsStore } = loadFacade();

    const hydrating = useExternalEmbedsStore.getState().hydrate(true, 'viewer-a');
    await settle();
    expect(useExternalEmbedsStore.getState()).toMatchObject({
      prefs: { youtube: 'hide' },
      hydrated: false,
    });
    expect(mockFetchViewerSettings).toHaveBeenCalledWith('viewer-a');
    // The unscoped v1 key is never read, and removed.
    expect(mockRemoveItem).toHaveBeenCalledWith('@mention_external_embeds');

    server.resolve({ externalEmbeds: { youtube: 'show', spotify: 'hide' } });
    await hydrating;
    await settle();
    expect(useExternalEmbedsStore.getState()).toMatchObject({
      prefs: { youtube: 'show', spotify: 'hide' },
      hydrated: true,
    });
    expect(JSON.parse(mockStorage.get(`${CACHE}:viewer-a`) ?? 'null')).toEqual({
      youtube: 'show',
      spotify: 'hide',
    });
  });

  it('reads the cache once per viewer, and only the cache while the private API is down', async () => {
    const { useExternalEmbedsStore } = loadFacade();
    await useExternalEmbedsStore.getState().hydrate(false);
    await useExternalEmbedsStore.getState().hydrate(false);
    expect(mockGetItem).toHaveBeenCalledTimes(1);
    expect(mockGetItem).toHaveBeenCalledWith(`${CACHE}:anon`);
    expect(mockFetchViewerSettings).not.toHaveBeenCalled();
    expect(useExternalEmbedsStore.getState().hydrated).toBe(true);
  });

  it('settles hydrated when the server has no choices or fails', async () => {
    const { useExternalEmbedsStore } = loadFacade();
    await useExternalEmbedsStore.getState().hydrate(true, 'viewer-a');
    expect(useExternalEmbedsStore.getState()).toMatchObject({ prefs: {}, hydrated: true });

    useExternalEmbedsStore.getState().resetViewerState('viewer-a');
    mockFetchViewerSettings.mockRejectedValueOnce(new Error('offline'));
    await useExternalEmbedsStore.getState().hydrate(true, 'viewer-b');
    expect(useExternalEmbedsStore.getState()).toMatchObject({ prefs: {}, hydrated: true });
  });

  it('reads a cache it cannot parse as no choices', async () => {
    mockStorage.set(`${CACHE}:viewer-a`, '{not json');
    mockFetchViewerSettings.mockResolvedValueOnce({ externalEmbeds: { giphy: 'show' } });
    const { useExternalEmbedsStore } = loadFacade();
    await useExternalEmbedsStore.getState().hydrate(true, 'viewer-a');
    expect(useExternalEmbedsStore.getState().prefs).toEqual({ giphy: 'show' });
  });

  it('saves several providers in one request, shows them at once and caches them', async () => {
    const { useExternalEmbedsStore } = loadFacade();
    await useExternalEmbedsStore.getState().hydrate(false, 'viewer-a');
    const save = deferred<unknown>();
    mockSaveViewerSettings.mockReturnValueOnce(save.promise);

    const saving = useExternalEmbedsStore
      .getState()
      .setManyPrefs({ youtube: 'show', spotify: 'show' });
    expect(useExternalEmbedsStore.getState().prefs).toEqual({ youtube: 'show', spotify: 'show' });
    expect(mockSaveViewerSettings).toHaveBeenCalledTimes(1);
    expect(mockSaveViewerSettings).toHaveBeenCalledWith('viewer-a', {
      externalEmbeds: { youtube: 'show', spotify: 'show' },
    });

    save.resolve({});
    await saving;
    await settle();
    expect(JSON.parse(mockStorage.get(`${CACHE}:viewer-a`) ?? 'null')).toEqual({
      youtube: 'show',
      spotify: 'show',
    });

    await useExternalEmbedsStore.getState().setPref('youtube', 'hide');
    expect(mockSaveViewerSettings).toHaveBeenLastCalledWith('viewer-a', {
      externalEmbeds: { youtube: 'hide' },
    });
    expect(useExternalEmbedsStore.getState().prefs).toEqual({ youtube: 'hide', spotify: 'show' });
  });

  it('puts the previous choices back when the save fails', async () => {
    const { useExternalEmbedsStore } = loadFacade();
    useExternalEmbedsStore.setState({ prefs: { youtube: 'hide' } });
    mockSaveViewerSettings.mockRejectedValueOnce(new Error('500'));

    await useExternalEmbedsStore.getState().setPref('youtube', 'show');
    expect(useExternalEmbedsStore.getState().prefs).toEqual({ youtube: 'hide' });
    expect(mockLogError).toHaveBeenCalledWith(
      'Failed to persist external-embed prefs',
      expect.any(Error),
    );
    await settle();
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('lets no work of the previous viewer reach the next one', async () => {
    const { useExternalEmbedsStore } = loadFacade();
    await useExternalEmbedsStore.getState().hydrate(false, 'viewer-a');

    // A save that fails after the reset rolls nothing back and caches nothing.
    useExternalEmbedsStore.setState({ prefs: { spotify: 'hide' } });
    const save = deferred<unknown>();
    mockSaveViewerSettings.mockReturnValueOnce(save.promise);
    const saving = useExternalEmbedsStore.getState().setPref('youtube', 'show');
    // A read the reset overtakes changes nothing either.
    const server = deferred<unknown>();
    mockFetchViewerSettings.mockReturnValueOnce(server.promise);

    useExternalEmbedsStore.getState().resetViewerState('viewer-a');
    expect(useExternalEmbedsStore.getState()).toMatchObject({ prefs: {}, hydrated: false });
    await settle();
    expect(mockRemoveItem).toHaveBeenCalledWith(`${CACHE}:viewer-a`);

    save.reject(new Error('500'));
    await saving;
    expect(useExternalEmbedsStore.getState().prefs).toEqual({});

    const next = useExternalEmbedsStore.getState().hydrate(true, 'viewer-b');
    await settle();
    expect(mockFetchViewerSettings).toHaveBeenCalledWith('viewer-b');
    useExternalEmbedsStore.getState().resetViewerState('viewer-b');
    server.resolve({ externalEmbeds: { youtube: 'hide' } });
    await next;
    await settle();
    expect(useExternalEmbedsStore.getState()).toMatchObject({ prefs: {}, hydrated: false });
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('keeps a selected field’s reference until it changes', async () => {
    const { useExternalEmbedsStore } = loadFacade();
    const before = useExternalEmbedsStore.getState();
    expect(useExternalEmbedsStore.getState()).toBe(before);
    await useExternalEmbedsStore.getState().setPref('giphy', 'show');
    expect(useExternalEmbedsStore.getState()).not.toBe(before);
    expect(useExternalEmbedsStore.getState().prefs).toEqual({ giphy: 'show' });
  });
});

describe('useHydrateExternalEmbeds', () => {
  it('hydrates once auth resolves, and again for a new viewer', async () => {
    const useExternalEmbedsStore = appStore;
    function Probe() {
      useHydrateExternalEmbeds();
      return null;
    }
    mockUseAuth.mockReturnValue({ isAuthResolved: false, canUsePrivateApi: false, user: null });
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    await act(async () => {
      renderer = TestRenderer.create(createElement(Probe));
    });
    expect(mockGetItem).not.toHaveBeenCalled();

    mockUseAuth.mockReturnValue({
      isAuthResolved: true,
      canUsePrivateApi: true,
      user: { id: 'viewer-a' },
    });
    mockFetchViewerSettings.mockResolvedValueOnce({ externalEmbeds: { youtube: 'show' } });
    await act(async () => {
      renderer?.update(createElement(Probe));
      await settle();
    });
    expect(mockFetchViewerSettings).toHaveBeenCalledWith('viewer-a');
    expect(useExternalEmbedsStore.getState()).toMatchObject({
      prefs: { youtube: 'show' },
      hydrated: true,
    });
    act(() => renderer?.unmount());
  });
});
