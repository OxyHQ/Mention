import type React from 'react';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

/**
 * The web `[username]` layout draws no chrome of its own: it feeds
 * `ProfileShell` (the chrome native and channels use too) and hands it the
 * route's navigator as `children`. These pin what the frame decides on the way
 * in. It turns the pathname into active or inactive, the view into loading, and
 * the strip's reselect into the jump the stats row makes.
 */

let mockPathname = '/@nate';
let mockSupervision = { ready: true, isError: false, supervised: false };
let mockCommunitiesPreview = true;
jest.mock('@/hooks/useSupervisionState', () => ({ useSupervisionState: () => mockSupervision }));
jest.mock('@/hooks/useCommunitiesPreview.bloom', () => ({
  useCommunitiesPreview: () => mockCommunitiesPreview,
}));
const mockPush = jest.fn();
const mockShell = jest.fn();
const mockTabs = jest.fn();
const mockViewArgs = jest.fn();
const mockScrollToContent = jest.fn();
let mockView: Record<string, unknown>;

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: (href: string) => mockPush(href) }),
  usePathname: () => mockPathname,
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  BloomColorScope: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/tabs/expo-router', () => ({
  RouterTabs: (props: object) => {
    mockTabs(props);
    return null;
  },
}));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('../ConnectionsHeader.bloom', () => {
  // `ConnectionsHeader`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ ConnectionsHeader: () => null }))() as Record<string, unknown>;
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
  return { ...mod, ConnectionsHeader: asView(mod.ConnectionsHeader) };
});
jest.mock('../ProfileShell', () => ({
  ProfileShell: (props: { children?: React.ReactNode; tabBar?: React.ReactNode }) => {
    mockShell(props);
    return (
      <>
        {props.tabBar}
        {props.children}
      </>
    );
  },
}));
jest.mock('../ProfileTabBarRow.bloom', () => {
  // `ProfileTabBarRow`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    ProfileTabBarRow: ({ children }: { children: React.ReactNode }) => children,
  }))() as Record<string, unknown>;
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
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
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
  return { ...mod, ProfileTabBarRow: asView(mod.ProfileTabBarRow) };
});
jest.mock('../ProfilePageHeader', () => ({
  profileTabsOffset: (height: number) => 125 + height,
}));
jest.mock('../hooks/useRoutedProfileUsername', () => ({ useRoutedProfileUsername: () => 'nate' }));
jest.mock('../hooks/usePersonProfileView', () => ({
  usePersonProfileView: (args: object) => {
    mockViewArgs(args);
    return mockView;
  },
}));

import ProfileChromeFrame from '../ProfileChromeFrame.web';

function makeView(overrides: Record<string, unknown> = {}) {
  return {
    loading: false,
    canonicalHref: null,
    profileData: { id: 'nate' },
    notFound: false,
    refresh: jest.fn(),
    bannerUri: 'https://example.com/banner.jpg',
    headerActions: null,
    summary: <Text>summary</Text>,
    seo: null,
    colorName: 'teal',
    isOwnProfile: false,
    handle: 'nate',
    tabDescriptors: [
      { key: 'posts', tab: 'posts', label: 'Posts' },
      { key: 'media', tab: 'media', label: 'Media' },
    ],
    chrome: { contentHeight: 255, scrollToContent: mockScrollToContent },
    ...overrides,
  };
}

function render() {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <ProfileChromeFrame>
        <Text testID="navigator">Slot</Text>
      </ProfileChromeFrame>,
    );
  });
  return tree;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPathname = '/@nate';
  mockView = makeView();
});

test('a tab route draws the shared shell, with the navigator as its content', () => {
  const tree = render();
  const shell = mockShell.mock.calls.at(-1)?.[0];
  expect(shell).toMatchObject({
    active: true,
    loading: false,
    banner: { uri: 'https://example.com/banner.jpg' },
  });
  expect(tree.root.findByProps({ testID: 'navigator' })).toBeTruthy();
  expect(mockViewArgs.mock.calls.at(-1)?.[0]).toMatchObject({
    active: true,
    activeKey: 'posts',
    username: 'nate',
  });
  expect(mockTabs.mock.calls.at(-1)?.[0].items).toEqual([
    { value: 'posts', label: 'Posts', href: '/@nate' },
    { value: 'media', label: 'Media', href: '/@nate/media' },
  ]);
  act(() => tree.unmount());
});

test('a sibling route (/followers) turns the chrome off but keeps the navigator', () => {
  mockPathname = '/@nate/followers';
  const tree = render();
  expect(mockShell.mock.calls.at(-1)?.[0].active).toBe(false);
  expect(tree.root.findByProps({ testID: 'navigator' })).toBeTruthy();
  act(() => tree.unmount());
});

test.each(['/followers', '/following', '/in-common', '/who-may-know', '/about', '/settings'])(
  'a sibling route %s supplies its own header to the shared shell',
  (suffix) => {
    mockPathname = `/@nate${suffix}`;
    const tree = render();
    expect(mockShell.mock.calls.at(-1)?.[0].routeHeader).toBeTruthy();
    expect(tree.root.findByProps({ testID: 'navigator' })).toBeTruthy();
    act(() => tree.unmount());
  },
);

test('a wrong-family URL holds the skeleton while the screen redirects', () => {
  mockView = makeView({ canonicalHref: '/c/nate' });
  const tree = render();
  expect(mockShell.mock.calls.at(-1)?.[0].loading).toBe(true);
  act(() => tree.unmount());
});

test('re-selecting the active tab jumps to where the strip starts, overlap included', () => {
  const tree = render();
  act(() => {
    mockTabs.mock.calls.at(-1)?.[0].onReselect();
  });
  expect(mockScrollToContent).toHaveBeenCalledWith(125 + 255);
  act(() => tree.unmount());
});

test('the stats row jumps to another tab by pushing its route', () => {
  const tree = render();
  const { onSelectTab } = mockViewArgs.mock.calls.at(-1)?.[0] as {
    onSelectTab: (d: object, href: string) => void;
  };
  act(() => onSelectTab({ key: 'media' }, '/@nate/media'));
  expect(mockPush).toHaveBeenCalledWith('/@nate/media');
  act(() => tree.unmount());
});

test.each([
  { ready: true, isError: false, supervised: true },
  { ready: false, isError: false, supervised: false },
  { ready: true, isError: true, supervised: false },
])('withholds the connections and about headers when supervision blocks the surface', (state) => {
  mockSupervision = state;
  for (const path of ['/followers', '/about']) {
    mockPathname = `/@nate${path}`;
    const tree = render();
    expect(mockShell.mock.calls.at(-1)?.[0].routeHeader).toBeUndefined();
    act(() => tree.unmount());
  }
  mockSupervision = { ready: true, isError: false, supervised: false };
});

test('withholds the community settings header outside the preview', () => {
  mockCommunitiesPreview = false;
  mockPathname = '/@nate/settings';
  const tree = render();
  expect(mockShell.mock.calls.at(-1)?.[0].routeHeader).toBeUndefined();
  act(() => tree.unmount());
  mockCommunitiesPreview = true;
});
