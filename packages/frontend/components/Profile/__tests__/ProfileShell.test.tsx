jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: (props: {
    header?: React.ReactNode;
    bottomBar?: React.ReactNode;
    children?: React.ReactNode;
  }) => {
    mockScreen(props);
    return (
      <>
        {props.header}
        {props.children}
        {props.bottomBar}
      </>
    );
  },
}));

import type React from 'react';
import { ScrollView, Text, View } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { ProfileShell, type ProfileShellProps } from '../ProfileShell';
import { ProfileUnavailable } from '../ProfileUnavailable';

const mockHeader = jest.fn();
const mockScreen = jest.fn();
const mockTabs = jest.fn();
const mockList = jest.fn();
const mockDock = jest.fn();
const mockSticky = jest.fn();
const mockCover = jest.fn();

jest.mock('@oxy.so/bloom/styles', () => ({
  ...jest.requireActual('@oxy.so/bloom/styles'),
  useSurfaceFill: () => 'rgb(20, 55, 84)',
}));
jest.mock('@oxy.so/bloom/layout', () => ({
  ...jest.requireActual('@oxy.so/bloom/layout'),
  HeaderDockProvider: (props: { children: React.ReactNode }) => {
    mockDock(props);
    return props.children;
  },
  StickySection: (props: { children: React.ReactNode }) => {
    mockSticky(props);
    return props.children;
  },
}));
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'),
  PageHeader: (props: object) => {
    mockHeader(props);
    return null;
  },
}));
jest.mock('@oxy.so/bloom/cover-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/cover-header'),
  CoverHeader: (props: { children: React.ReactNode }) => {
    mockCover(props);
    return props.children;
  },
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ isDark: false }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string }) => options.defaultValue,
  }),
}));
jest.mock('@/components/UserName', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/common/EmptyState.bloom', () => ({ EmptyState: () => null }));
jest.mock('../ProfileSkeleton.bloom', () => {
  // `ProfileSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ ProfileSkeleton: () => null }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, ProfileSkeleton: asView(mod.ProfileSkeleton) };
});
jest.mock('../ProfileTabs', () => ({
  ProfileTabs: (props: {
    listHeaderComponent?: React.ReactNode;
    listStickyHeaderComponent?: React.ReactNode;
  }) => {
    mockTabs(props);
    return (
      <>
        {props.listHeaderComponent}
        {props.listStickyHeaderComponent}
      </>
    );
  },
}));
jest.mock('@oxy.so/bloom/list', () => {
  const React_ = require('react') as typeof React;
  type MockProps = {
    ListHeaderComponent?: React.ReactNode;
    data: readonly string[];
    renderItem: (info: { item: string }) => React.ReactNode;
  };
  return {
    ...jest.requireActual('@oxy.so/bloom/list'),
    VirtualList: (props: MockProps) => {
      mockList(props);
      return (
        <>
          {props.ListHeaderComponent}
          {props.data.map((item) => (
            <React_.Fragment key={item}>{props.renderItem({ item })}</React_.Fragment>
          ))}
        </>
      );
    },
  };
});

type TabsProps = NonNullable<ProfileShellProps['tabs']>;
function makeProps(tab: TabsProps['tab'] = 'lists'): ProfileShellProps & { tabs: TabsProps } {
  return {
    chrome: {
      scrollToContent: jest.fn(),
      loadMore: jest.fn(),
      scrollToTabs: jest.fn(),
      registerTabsJump: jest.fn(),
    },
    loading: false,
    notFound: false,
    onRetry: jest.fn(async () => undefined),
    profileData: {
      id: 'person',
      username: 'person',
      name: { displayName: 'Person' },
      design: { displayName: 'Person' },
    },
    banner: { uri: 'https://example.com/banner.jpg' },
    headerActions: null,
    summary: <Text>Profile summary</Text>,
    tabBar: <Text>Profile tabs</Text>,
    tabs: { tab, profileId: 'person', isOwnProfile: false, isPrivate: false },
  };
}
function renderShell(props: ProfileShellProps) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ProfileShell {...props} />);
  });
  return tree;
}

beforeEach(() => {
  jest.clearAllMocks();
});

test('non-feed tabs have one list owner and measure docking from its header', () => {
  const props = makeProps();
  const tree = renderShell(props);
  expect(tree.root.findAllByType(ScrollView)).toHaveLength(0);
  expect(mockDock.mock.calls.at(-1)?.[0].scrollY).toBeUndefined();
  expect(mockHeader.mock.calls.at(-1)?.[0]).toMatchObject({
    titleReveal: 'onDock',
  });
  expect(mockList.mock.calls.at(-1)?.[0]).toMatchObject({
    stickyHeaderIndices: [0],
    onEndReached: props.chrome.loadMore,
  });
  // The strip's dock target is its Y in the list: the measured header block.
  expect(mockSticky.mock.calls.at(-1)?.[0].offset).toBeUndefined();
  const header = tree.root
    .findAllByType(View)
    .find((node) => typeof node.props.onLayout === 'function');
  act(() => {
    header!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 357 } } });
  });
  expect(mockSticky.mock.calls.at(-1)?.[0].offset).toBe(357);
  act(() => tree.unmount());
});

test.each(['posts', 'media'] as const)('%s retains its own virtualized scroll owner', (tab) => {
  const props = makeProps(tab);
  const tree = renderShell(props);
  expect(mockList).not.toHaveBeenCalled();
  const tabs = mockTabs.mock.calls.at(-1)?.[0];
  expect(tabs.listOwnsScroll).toBe(true);
  expect(tabs.listContentHeaderComponent).toBeTruthy();
  expect(tabs.listStickyHeaderComponent).toBeTruthy();
  act(() => tree.unmount());
});

test('the summary rises into the banner through Bloom CoverHeader, and only there', () => {
  const props = makeProps();
  const tree = renderShell(props);
  expect(mockCover).toHaveBeenCalledTimes(1);
  expect(mockCover.mock.calls[0][0]).toMatchObject({
    testID: 'profile-hero',
    coverSource: 'https://example.com/banner.jpg',
    coverHeight: 170,
    overlap: 45,
    children: props.summary,
  });
  // No second mechanism: nothing in the shell moves the summary itself.
  for (const node of tree.root.findAllByType(View)) {
    const style = [node.props.style].flat(Infinity).filter(Boolean) as Record<string, unknown>[];
    expect(
      style.some(
        (entry) =>
          'transform' in entry || (typeof entry.marginTop === 'number' && entry.marginTop < 0),
      ),
    ).toBe(false);
  }
  act(() => tree.unmount());
});

test('native paints the route in the surface the chrome paints, not the theme background', () => {
  const tree = renderShell(makeProps());
  const root = tree.root.findAllByType(View)[0];
  expect(mockScreen.mock.calls.at(-1)?.[0].style).toEqual([
    undefined,
    { backgroundColor: 'rgb(20, 55, 84)' },
  ]);
  act(() => tree.unmount());
});

test('banner, summary and tabs are one block painted in the surface fill', () => {
  const tree = renderShell(makeProps());
  const header = tree.root
    .findAllByType(View)
    .find((node) => typeof node.props.onLayout === 'function');
  expect(header!.props.style).toMatchObject({ backgroundColor: 'rgb(20, 55, 84)' });
  act(() => tree.unmount());
});

test('a channel without media keeps its inline header', () => {
  const tree = renderShell({ ...makeProps(), banner: null });
  expect(mockCover).not.toHaveBeenCalled();
  expect(mockScreen.mock.calls.at(-1)?.[0].headerPlacement).toBe('inset');
  act(() => tree.unmount());
});

test('a private feed uses the shell list instead of mounting another viewport', () => {
  const props = makeProps('posts');
  props.tabs.isPrivate = true;
  const tree = renderShell(props);
  expect(mockList).toHaveBeenCalled();
  expect(mockTabs.mock.calls.at(-1)?.[0].listOwnsScroll).toBeUndefined();
  act(() => tree.unmount());
});

// The `/you` tab is a ROOT tab. Bloom's PageHeader draws Back whenever it is
// handed `onBack`, so the shell withholds it there, while a pushed profile
// (`/@handle`) keeps its Back.
test('a pushed profile has Back; the root profile tab does not', () => {
  // A pushed profile leaves `onBack` to its Screen, which offers the app's Back;
  // the root profile tab declines it outright.
  const pushed = renderShell(makeProps());
  expect(mockHeader.mock.calls.at(-1)?.[0].onBack).toBeUndefined();
  act(() => pushed.unmount());

  mockHeader.mockClear();
  const rootTab = renderShell({ ...makeProps(), isRootTab: true });
  expect(mockHeader).toHaveBeenCalled();
  expect(mockHeader.mock.calls.at(-1)?.[0].onBack).toBeNull();
  act(() => rootTab.unmount());
});

test('with no profile, it says "not found" or offers a retry — whichever the lookup answered', () => {
  const onRetry = jest.fn(async () => undefined);
  const missing = renderShell({ ...makeProps(), profileData: null, notFound: true, onRetry });
  expect(missing.root.findByType(ProfileUnavailable).props).toMatchObject({
    notFound: true,
    onRetry,
  });
  act(() => missing.unmount());

  const failed = renderShell({ ...makeProps(), profileData: null, notFound: false, onRetry });
  expect(failed.root.findByType(ProfileUnavailable).props.notFound).toBe(false);
  act(() => failed.unmount());

  const loading = renderShell({
    ...makeProps(),
    loading: true,
    profileData: null,
    notFound: false,
    onRetry,
  });
  expect(loading.root.findAllByType(ProfileUnavailable)).toHaveLength(0);
  act(() => loading.unmount());
});

it('hands an exact seed to Screen, which claims it for the whole shell', () => {
  const props = makeProps();
  if (!props.profileData) throw new Error('Profile fixture required');
  const tree = renderShell({
    ...props,
    profileData: {
      ...props.profileData,
      design: { ...props.profileData.design, color: '#ABC' },
    },
  });
  // An exact seed is the Screen's claim too, so it themes the whole shell like a preset.
  expect(mockScreen.mock.calls.at(-1)?.[0]).toMatchObject({ seed: '#aabbcc' });
  act(() => tree.unmount());
});

it('hands a preset to Screen, which claims it for the whole shell', () => {
  const props = makeProps();
  if (!props.profileData) throw new Error('Profile fixture required');
  const tree = renderShell({
    ...props,
    profileData: {
      ...props.profileData,
      design: { ...props.profileData.design, color: 'mint' },
    },
  });
  expect(mockScreen.mock.calls.at(-1)?.[0]).toMatchObject({ colorPreset: 'mint' });
  expect(mockScreen.mock.calls.at(-1)?.[0].seed).toBeUndefined();
  act(() => tree.unmount());
});
