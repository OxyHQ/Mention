/**
 * The thread preferences: `Sources/MentionSettings/ThreadPreferencesStore.bloom`, the one store,
 * behind its TS facade. Each test loads a fresh copy of both (`jest.isolateModules`), so the read
 * that starts at import runs against that test's storage.
 */
import { createElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { useThreadPreferences, useThreadPreferencesStore } from '@/hooks/useThreadPreferences';

const mockSaved = new Map<string, unknown>();
const mockGet = jest.fn(async (key: string) => (mockSaved.has(key) ? mockSaved.get(key) : null));
const mockSet = jest.fn(async (key: string, value: unknown) => {
  mockSaved.set(key, value);
});
// Called through, since the app's copy is imported (hoisted) before these are made.
jest.mock('@/utils/storage', () => ({
  Storage: {
    get: (key: string) => mockGet(key),
    set: (key: string, value: unknown) => mockSet(key, value),
  },
}));

type Facade = typeof import('@/hooks/useThreadPreferences');

/** A fresh store and facade. */
function loadFacade(): Facade {
  let facade: Facade | undefined;
  jest.isolateModules(() => {
    facade = require('@/hooks/useThreadPreferences');
  });
  return facade as Facade;
}

/** The read that starts at import has settled. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mockSaved.clear();
  mockGet.mockClear();
  mockSet.mockClear();
});

describe('useThreadPreferencesStore', () => {
  it('holds the defaults until the mockSaved preferences are read', async () => {
    const { useThreadPreferencesStore } = loadFacade();
    expect(useThreadPreferencesStore.getState()).toMatchObject({
      treeView: true,
      sortOrder: 'top',
      voteStyle: 'heart',
      loaded: false,
    });
    await settle();
    expect(useThreadPreferencesStore.getState().loaded).toBe(true);
  });

  it('reads the mockSaved preferences once, at import', async () => {
    mockSaved.set('pref:thread:treeView', false);
    mockSaved.set('pref:thread:sortOrder', 'newest');
    mockSaved.set('pref:post:voteStyle', 'pill');
    const { useThreadPreferencesStore } = loadFacade();
    await settle();
    expect(useThreadPreferencesStore.getState()).toMatchObject({
      treeView: false,
      sortOrder: 'newest',
      voteStyle: 'pill',
      loaded: true,
    });
    expect(mockGet).toHaveBeenCalledTimes(3);

    mockSaved.set('pref:thread:sortOrder', 'oldest');
    await useThreadPreferencesStore.getState().load();
    expect(useThreadPreferencesStore.getState().sortOrder).toBe('newest');
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('reads a mockSaved value that is not one of the choices as the default', async () => {
    mockSaved.set('pref:thread:treeView', 'yes');
    mockSaved.set('pref:thread:sortOrder', 'best');
    mockSaved.set('pref:post:voteStyle', 42);
    const { useThreadPreferencesStore } = loadFacade();
    await settle();
    expect(useThreadPreferencesStore.getState()).toMatchObject({
      treeView: true,
      sortOrder: 'top',
      voteStyle: 'heart',
      loaded: true,
    });
  });

  it('stays unloaded when the read fails, and reads again on the next load', async () => {
    mockGet.mockRejectedValueOnce(new Error('storage unavailable'));
    const { useThreadPreferencesStore } = loadFacade();
    await settle();
    expect(useThreadPreferencesStore.getState().loaded).toBe(false);

    mockSaved.set('pref:thread:sortOrder', 'oldest');
    await useThreadPreferencesStore.getState().load();
    expect(useThreadPreferencesStore.getState()).toMatchObject({
      sortOrder: 'oldest',
      loaded: true,
    });
  });

  it('saves each change under its key, and every reader sees it', async () => {
    const { useThreadPreferencesStore } = loadFacade();
    await settle();
    const seen: string[] = [];
    const unsubscribe = useThreadPreferencesStore.subscribe((state) =>
      seen.push(`${state.treeView} ${state.sortOrder} ${state.voteStyle}`),
    );
    const { setTreeView, setSortOrder, setVoteStyle } = useThreadPreferencesStore.getState();

    setTreeView(false);
    setSortOrder('oldest');
    setVoteStyle('pill');
    unsubscribe();

    expect(mockSet.mock.calls).toEqual([
      ['pref:thread:treeView', false],
      ['pref:thread:sortOrder', 'oldest'],
      ['pref:post:voteStyle', 'pill'],
    ]);
    expect(seen).toEqual(['false top heart', 'false oldest heart', 'false oldest pill']);
    expect(useThreadPreferencesStore.getState()).toMatchObject({
      treeView: false,
      sortOrder: 'oldest',
      voteStyle: 'pill',
    });
  });

  it('gives a component the tree view and the order, and draws it again when one changes', async () => {
    // The app's own copy, which renders with the test's React.
    await settle();
    const drawn: { treeView: boolean; sortOrder: string }[] = [];
    function Probe() {
      drawn.push(useThreadPreferences());
      return null;
    }
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(createElement(Probe));
    });
    act(() => useThreadPreferencesStore.getState().setSortOrder('newest'));
    act(() => renderer?.unmount());

    expect(drawn).toEqual([
      { treeView: true, sortOrder: 'top' },
      { treeView: true, sortOrder: 'newest' },
    ]);
  });
});
