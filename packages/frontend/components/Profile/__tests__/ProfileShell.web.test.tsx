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
import { Text, View } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { ProfileShell, type ProfileShellProps } from '../ProfileShell';

const mockHeader = jest.fn();
const mockScreen = jest.fn();
const mockTabs = jest.fn();
const mockList = jest.fn();
const mockDock = jest.fn();
const mockSticky = jest.fn();
const mockCover = jest.fn();

// The shell decides its branch from `Platform.OS` at module load.
// The native list owner; the web shell scrolls the document.
jest.mock('@oxy.so/bloom/list', () => ({
  ...jest.requireActual('@oxy.so/bloom/list'),
  VirtualList: () => null,
}));
jest.mock('@oxy.so/bloom/styles', () => ({
  ...jest.requireActual('@oxy.so/bloom/styles'),
  useSurfaceFill: () => 'rgb(20, 55, 84)',
}));
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return Object.defineProperty(Object.create(actual), 'Platform', {
    value: {
      ...actual.Platform,
      OS: 'web',
      select: (spec: Record<string, unknown>) => spec.web ?? spec.default,
    },
  });
});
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
jest.mock('@shopify/flash-list', () => {
  const React_ = require('react') as typeof React;
  type MockProps = {
    ListHeaderComponent?: React.ReactNode;
    data: readonly string[];
    renderItem: (info: { item: string }) => React.ReactNode;
  };
  return {
    FlashList: React_.forwardRef<unknown, MockProps>((props, _ref) => {
      mockList(props);
      return (
        <>
          {props.ListHeaderComponent}
          {props.data.map((item) => (
            <React_.Fragment key={item}>{props.renderItem({ item })}</React_.Fragment>
          ))}
        </>
      );
    }),
  };
});

type TabsProps = NonNullable<ProfileShellProps['tabs']>;
function makeProps(tab: TabsProps['tab'] = 'lists'): ProfileShellProps & { tabs: TabsProps } {
  return {
    chrome: {
      loadMore: jest.fn(),
      scrollToContent: jest.fn(),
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

beforeEach(() => {
  jest.clearAllMocks();
});

const navigator = <Text testID="navigator">Slot</Text>;
function webProps(): ProfileShellProps {
  const { tabs: _tabs, ...base } = makeProps();
  return base;
}

test('the navigator keeps ONE tree position through every state', () => {
  const base = webProps();
  const states: Partial<ProfileShellProps>[] = [
    { loading: true, profileData: null },
    { loading: false, profileData: null, notFound: true },
    {},
    { active: false },
    {},
  ];
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <ProfileShell {...base} {...states[0]}>
        {navigator}
      </ProfileShell>,
    );
  });
  const first = tree.root.findByProps({ testID: 'navigator' });
  for (const state of states.slice(1)) {
    act(() =>
      tree.update(
        <ProfileShell {...base} {...state}>
          {navigator}
        </ProfileShell>,
      ),
    );
    // Same instance: React kept it mounted rather than rebuilding it.
    expect(tree.root.findByProps({ testID: 'navigator' })).toBe(first);
  }
  expect(mockTabs).not.toHaveBeenCalled();
  act(() => tree.unmount());
});

test('web paints the header block, and leaves the page and the feed to the content panel', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ProfileShell {...webProps()}>{navigator}</ProfileShell>);
  });
  const [header] = tree.root.findAllByType(View);
  expect(mockScreen.mock.calls.at(-1)?.[0].style).toBeUndefined();
  expect(header.props.style).toMatchObject({ backgroundColor: 'rgb(20, 55, 84)' });
  act(() => tree.unmount());
});

test('inactive, it draws no chrome at all', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <ProfileShell {...webProps()} active={false}>
        {navigator}
      </ProfileShell>,
    );
  });
  expect(mockHeader).not.toHaveBeenCalled();
  expect(mockCover).not.toHaveBeenCalled();
  expect(mockSticky).not.toHaveBeenCalled();
  act(() => tree.unmount());
});

test('ready, it draws the same chrome as native around the navigator', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ProfileShell {...webProps()}>{navigator}</ProfileShell>);
  });
  expect(mockScreen.mock.calls.at(-1)?.[0]).toMatchObject({
    scroll: 'auto',
    headerPlacement: 'overlay',
  });
  expect(mockCover.mock.calls.at(-1)?.[0]).toMatchObject({
    testID: 'profile-hero',
    coverHeight: 170,
    overlap: 45,
  });
  expect(mockSticky).toHaveBeenCalled();
  expect(mockList).not.toHaveBeenCalled();
  act(() => tree.unmount());
});

test('without children (a channel on web), it renders the tabs itself', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ProfileShell {...makeProps()} banner={null} />);
  });
  expect(mockTabs).toHaveBeenCalled();
  expect(mockCover).not.toHaveBeenCalled();
  act(() => tree.unmount());
});

it('hands an exact seed to Screen, which claims it for the whole shell', () => {
  const props = makeProps();
  const profileData = props.profileData;
  if (!profileData) throw new Error('Profile fixture required');
  let tree: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <ProfileShell
        {...props}
        profileData={{
          ...profileData,
          design: { ...profileData.design, color: '#ABC' },
        }}
      />,
    );
  });
  // An exact seed is the Screen's claim too, so it themes the whole shell like a preset.
  expect(mockScreen.mock.calls.at(-1)?.[0]).toMatchObject({ seed: '#aabbcc' });
  act(() => tree.unmount());
});
