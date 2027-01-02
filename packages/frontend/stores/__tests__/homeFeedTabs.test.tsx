import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

type Rail = typeof import('../railWidgets');
type Tabs = typeof import('../homeFeedTabs');
const KEY = 'bloom.kv:mention.shell:tabsHidden';
const mockPlatform = { OS: 'web' };
const mockRead = jest.fn();
const mockWrite = jest.fn();
const values = new Map<string, string>();
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: jest.fn((key: string, value: string) => {
    values.set(key, value);
  }),
};
let mockBrowserStorage: typeof storage | undefined;
jest.mock('react-native', () => ({ Platform: mockPlatform }));
jest.mock('@oxy.so/bloom/theme', () => ({ webLocalStorage: mockBrowserStorage }));
jest.mock('@/utils/storage', () => ({ Storage: { get: mockRead, set: mockWrite } }));

/** A new page or app process, using the renderer's instance of React. */
function launch(os = 'web', blocked = false) {
  mockPlatform.OS = os;
  mockBrowserStorage = os === 'web' && !blocked ? storage : undefined;
  let tabs!: Tabs;
  jest.isolateModules(() => {
    jest.doMock('react', () => React);
    tabs = jest.requireActual<Tabs>('../homeFeedTabs');
  });
  return tabs;
}

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
let page: EventTarget;
const roots = new Set<TestRenderer.ReactTestRenderer>();

function mount(tabs: Tabs) {
  const frames: boolean[] = [];
  function Strip() {
    frames.push(tabs.useHomeFeedTabsOpen());
    return null;
  }
  let root!: TestRenderer.ReactTestRenderer;
  act(() => {
    root = TestRenderer.create(<Strip />);
    roots.add(root);
  });
  return {
    frames,
    unmount: () =>
      act(() => {
        root.unmount();
        roots.delete(root);
      }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  values.clear();
  page = Object.assign(new EventTarget(), { localStorage: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
});

afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  roots.clear();
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

it.each(['android', 'ios'])(
  'uses the saved value on the first %s frame without writing',
  async (os) => {
    mockRead.mockResolvedValueOnce(true);
    const tabs = launch(os);
    await tabs.restoreHomeFeedTabs();
    expect(mockRead).toHaveBeenCalledWith(KEY);
    const strip = mount(tabs);
    expect(strip.frames).toEqual([false]);
    expect(mockWrite).not.toHaveBeenCalled();
    act(tabs.toggleHomeFeedTabs);
    expect(strip.frames).toEqual([false, true]);
    expect(mockWrite).toHaveBeenCalledWith(KEY, false);
  },
);

it.each([null, false, 'true'])(
  'starts open on native with %p and keeps the choice in memory',
  async (value) => {
    mockRead.mockResolvedValueOnce(value);
    mockWrite.mockResolvedValueOnce(false);
    const tabs = launch('android');
    await tabs.restoreHomeFeedTabs();
    const strip = mount(tabs);
    expect(strip.frames).toEqual([true]);
    act(tabs.toggleHomeFeedTabs);
    strip.unmount();
    expect(mount(tabs).frames).toEqual([false]);
  },
);

it('uses the existing web value from the first frame, including after a reload', () => {
  values.set(KEY, 'true');
  const tabs = launch();
  const first = mount(tabs);
  const second = mount(tabs);
  expect(first.frames).toEqual([false]);
  expect(storage.setItem).not.toHaveBeenCalled();
  act(tabs.toggleHomeFeedTabs);
  expect(first.frames).toEqual([false, true]);
  expect(second.frames).toEqual(first.frames);
  expect(storage.setItem).toHaveBeenCalledWith(KEY, 'false');
  expect(mount(launch()).frames).toEqual([true]);
});

it('follows another window, including removal and clear, without echoing its writes', () => {
  const tabs = launch();
  const strip = mount(tabs);
  function notify(key: string | null, storageArea: object = storage) {
    act(() => {
      page.dispatchEvent(Object.assign(new Event('storage'), { key, storageArea }));
    });
  }
  values.set(KEY, 'true');
  Object.defineProperty(page, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('storage access revoked');
    },
  });
  notify(KEY);
  Object.defineProperty(page, 'localStorage', { value: storage });
  notify('another preference');
  notify(KEY, {});
  expect(strip.frames).toEqual([true]);
  notify(KEY);
  values.delete(KEY);
  notify(KEY);
  values.set(KEY, 'true');
  notify(KEY);
  values.clear();
  notify(null);
  expect(strip.frames).toEqual([true, false, true, false, true]);
  expect(storage.setItem).not.toHaveBeenCalled();
  strip.unmount();
  values.set(KEY, 'true');
  expect(mount(tabs).frames).toEqual([false]);
});

it.each(['blocked', 'full'])('still folds and reopens with %s web storage', (reason) => {
  const tabs = launch('web', reason === 'blocked');
  // Bloom's guarded adapter ignores writes when the storage quota is full.
  if (reason === 'full') storage.setItem.mockImplementationOnce(() => undefined);
  const strip = mount(tabs);
  act(tabs.toggleHomeFeedTabs);
  expect(strip.frames).toEqual([true, false]);
  strip.unmount();
  const back = mount(tabs);
  act(tabs.toggleHomeFeedTabs);
  expect(back.frames).toEqual([false, true]);
});

const RAIL_KEY = 'bloom.kv:mention.rail:record';
function launchRail(os = 'web') {
  mockPlatform.OS = os;
  mockBrowserStorage = os === 'web' ? storage : undefined;
  let rail!: Rail;
  jest.isolateModules(() => {
    jest.doMock('react', () => React);
    rail = jest.requireActual<Rail>('../railWidgets');
  });
  return rail;
}
function watchRail(rail: Rail) {
  const seen: boolean[] = [];
  function Observer() {
    seen.push(rail.useFaircoinWidget());
    return null;
  }
  act(() => {
    roots.add(TestRenderer.create(<Observer />));
  });
  return seen;
}

it('only opts in for an enabled rail record and keeps Home preferences independent', () => {
  values.set(KEY, 'true');
  values.set(RAIL_KEY, '{bad json');
  const rail = launchRail();
  const frames = watchRail(rail);
  expect(frames).toEqual([false]);
  act(() => rail.setFaircoinWidget(true));
  expect(frames).toEqual([false, true]);
  expect(values.get(RAIL_KEY)).toBe('{"faircoinPrice":true}');
  expect(values.get(KEY)).toBe('true');
  expect(watchRail(launchRail())).toEqual([true]);
});

it('restores the native rail record without overwriting a newer setting', async () => {
  mockRead.mockResolvedValueOnce({ faircoinPrice: true });
  const rail = launchRail('ios');
  const restoring = rail.restoreRailWidgets();
  rail.setFaircoinWidget(false);
  await restoring;
  expect(mockWrite).toHaveBeenCalledWith(RAIL_KEY, { faircoinPrice: false });
  expect(watchRail(rail)).toEqual([false]);
});
