jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: ({ children }: { children: React.ReactNode }) => children,
  useScreenBack: () => mockBack,
}));
jest.mock('@/utils/shareLink', () => ({ shareLink: jest.fn() }));
jest.mock('@oxy.so/bloom/loading', () => ({
  ...jest.requireActual('@oxy.so/bloom/loading'),
  Loading: () => null,
}));
jest.mock('@/hooks/useSupervisionState', () => ({
  useSupervisionState: () => ({ ready: true, supervised: false, isError: false }),
}));
import type React from 'react';
import { Text, View } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * Followers / Following for a handle that has no account.
 *
 * OxyHQ/Mention#1124, reproduced on production web: `/@qa_missing/followers`
 * got a 404 from the profile lookup, the title said "Profile not found", and the
 * body kept eight loading skeletons forever — the list's own `loading` flag
 * started `true` and only a fetch could clear it, but it never fetched without
 * a profile id.
 */

type ProfileState = {
  data: {
    id: string;
    username: string;
    isFederated?: boolean;
    design: { displayName: string };
  } | null;
  loading: boolean;
  error: boolean;
  notFound: boolean;
  refresh: jest.Mock;
};

let mockProfile: ProfileState;
const mockGetUserFollowers = jest.fn();
const mockGetUserFollowing = jest.fn();
const mockApiGet = jest.fn();
const mockBack = jest.fn();
let mockPathname = '/@qa_missing/followers';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => jest.requireMock('expo-router').router,
  useLocalSearchParams: () => ({ username: '@qa_missing' }),
  usePathname: () => mockPathname,
  router: { push: jest.fn() },
}));
jest.mock('@/hooks/useProfileData', () => ({ useProfileData: () => mockProfile }));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: (...args: unknown[]) => mockApiGet(...args) },
}));

jest.mock('@/hooks/useRecommendations', () => ({
  useRecommendations: () => ({
    recommendations: [],
    isError: false,
    error: null,
    isLoading: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'viewer-1', username: 'viewer', name: { displayName: 'Viewer' } },
    oxyServices: {
      follows: {
        followers: mockGetUserFollowers,
        following: mockGetUserFollowing,
        mutuals: jest.fn(async () => ({ mutuals: [] })),
      },
    },
  }),
}));
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: ({ username }: { username?: string }) => username,
}));
jest.mock('@oxy.so/core/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/lib/actorCache', () => ({
  actorWriter: () => ({ cacheActors: jest.fn(), cacheActor: jest.fn() }),
}));
jest.mock('@/utils/authErrors', () => ({ isAuthError: () => false }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

jest.mock('@/components/ProfileCard', () => {
  const { Text: RNText, View: RNView } =
    jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ProfileCard: ({ profile }: { profile: { username: string } }) => (
      <RNText>{`row:${profile.username}`}</RNText>
    ),
    ProfileCardSkeletonList: () => <RNView testID="connections-skeletons" />,
  };
});
jest.mock('@/components/common/EmptyState.bloom', () => {
  const {
    Pressable,
    Text: RNText,
    View: RNView,
  } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    // Two empty states share this component: the missing profile (illustration
    // `notFound`) and an empty list, told apart by the illustration.
    EmptyState: ({
      title,
      action,
      error,
      illustration,
    }: {
      title?: string;
      action?: { label: string; onPress: () => void };
      error?: { message: string; onRetry?: () => Promise<void> };
      illustration?: string;
    }) =>
      error ? (
        <Pressable
          testID="connections-error"
          onPress={() => {
            void error.onRetry?.();
          }}
        >
          <RNText>{error.message}</RNText>
        </Pressable>
      ) : illustration !== 'notFound' ? (
        <RNView testID="connections-empty" accessibilityHint={illustration}>
          <RNText>{title}</RNText>
        </RNView>
      ) : (
        <RNView testID="profile-not-found">
          <RNText>{title}</RNText>
          {action ? (
            <Pressable testID="not-found-back" onPress={action.onPress}>
              <RNText>{action.label}</RNText>
            </Pressable>
          ) : null}
        </RNView>
      ),
  };
});
jest.mock('@/components/Error.bloom', () => {
  // `Error`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { Pressable, Text: RNText } =
      jest.requireActual<typeof import('react-native')>('react-native');
    return {
      Error: ({ message, onRetry }: { message: string; onRetry: () => void }) => (
        <Pressable testID="connections-error" onPress={onRetry}>
          <RNText>{message}</RNText>
        </Pressable>
      ),
    };
  })() as Record<string, unknown>;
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
  return { ...mod, Error: asView(mod.Error) };
});
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'),
  PageHeader: () => null,
}));
jest.mock('@oxy.so/bloom/typography', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/typography'),
    Text: RNText,
  };
});
jest.mock('@oxy.so/bloom/icons/RiArrowRightSLine', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons/RiArrowRightSLine'),
  RiArrowRightSLine: () => null,
}));
jest.mock('@oxy.so/bloom/icons/RiGroupFill', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons/RiGroupFill'),
  RiGroupFill: () => null,
}));
jest.mock('@oxy.so/bloom/icons/RiGroupLine', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons/RiGroupLine'),
  RiGroupLine: () => null,
}));
jest.mock('@oxy.so/bloom/tabs', () => ({
  ...jest.requireActual('@oxy.so/bloom/tabs'),
  Tabs: () => null,
  TabsTrigger: () => null,
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  ...require('@/test-support/bloomTokenStyles'),
  BloomColorScope: ({ children }: { children: React.ReactNode }) => children,
  useTheme: () => ({ colors: { card: '#fff', textSecondary: '#666' } }),
}));
jest.mock('@oxy.so/bloom/list', () => {
  const { Text: RNText, View: RNView } =
    jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/list'),
    VirtualList: ({
      data,
      renderItem,
      ListEmptyComponent,
    }: {
      data: unknown[];
      renderItem: (info: { item: unknown }) => React.ReactNode;
      ListEmptyComponent: React.ReactNode;
    }) => (
      <RNView testID="connections-list">
        {data.length === 0
          ? ListEmptyComponent
          : data.map((item, i) => <RNView key={i}>{renderItem({ item })}</RNView>)}
        <RNText>{`count:${data.length}`}</RNText>
      </RNView>
    ),
  };
});

import ConnectionsScreen from '../ConnectionsScreen';

const byTestId = (tree: TestRenderer.ReactTestRenderer, testID: string) =>
  tree.root.findAll((node) => node.props.testID === testID && typeof node.type === 'string');

const texts = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root
    .findAllByType(Text)
    .flatMap((node) => node.props.children)
    .filter((c) => typeof c === 'string');

let mounted: TestRenderer.ReactTestRenderer | null = null;

async function renderScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <View>
          <ConnectionsScreen />
        </View>
      </QueryClientProvider>,
    );
  });
  // Let any enabled query resolve and re-render.
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  mounted = tree;
  return tree;
}

afterEach(() => {
  if (mounted) act(() => mounted!.unmount());
  mounted = null;
});

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  jest.clearAllMocks();
  mockPathname = '/@qa_missing/followers';
  mockGetUserFollowers.mockResolvedValue({ followers: [] });
  mockGetUserFollowing.mockResolvedValue({ following: [] });
});

describe.each(['followers', 'following'])('the %s route', (tab) => {
  beforeEach(() => {
    mockPathname = `/@qa_missing/${tab}`;
  });

  it('ends loading on a definitive 404 and offers a way back', async () => {
    mockProfile = { data: null, loading: false, error: true, notFound: true, refresh: jest.fn() };
    const tree = await renderScreen();

    expect(byTestId(tree, 'connections-skeletons')).toHaveLength(0);
    expect(byTestId(tree, 'profile-not-found')).toHaveLength(1);
    expect(texts(tree)).toContain('Profile not found');

    act(
      () =>
        byTestId(tree, 'not-found-back')[0].props.onClick?.() ??
        byTestId(tree, 'not-found-back')[0].props.onPress?.(),
    );
    expect(mockBack).toHaveBeenCalled();
    expect(mockGetUserFollowers).not.toHaveBeenCalled();
    expect(mockGetUserFollowing).not.toHaveBeenCalled();
  });

  it('offers a retry, not "not found", when the lookup failed', async () => {
    const refresh = jest.fn(async () => undefined);
    mockProfile = { data: null, loading: false, error: true, notFound: false, refresh };
    const tree = await renderScreen();

    expect(byTestId(tree, 'connections-skeletons')).toHaveLength(0);
    expect(byTestId(tree, 'profile-not-found')).toHaveLength(0);
    const error = byTestId(tree, 'connections-error');
    expect(error).toHaveLength(1);

    act(() => error[0].props.onClick?.() ?? error[0].props.onPress?.());
    expect(refresh).toHaveBeenCalled();
  });

  it('keeps the skeletons only while the profile is still being looked up', async () => {
    mockProfile = { data: null, loading: true, error: false, notFound: false, refresh: jest.fn() };
    const tree = await renderScreen();

    expect(byTestId(tree, 'connections-skeletons')).toHaveLength(1);
  });

  it('shows the empty state for a real profile with no connections', async () => {
    mockProfile = {
      data: { id: 'profile-1', username: 'qa_missing', design: { displayName: 'QA' } },
      loading: false,
      error: false,
      notFound: false,
      refresh: jest.fn(),
    };
    const tree = await renderScreen();

    expect(byTestId(tree, 'connections-skeletons')).toHaveLength(0);
    expect(byTestId(tree, 'profile-not-found')).toHaveLength(0);
    expect(texts(tree)).toContain('count:0');
    expect(texts(tree)).toContain(
      tab === 'followers' ? 'No followers yet' : 'Not following anyone yet',
    );
    const empty = byTestId(tree, 'connections-empty');
    expect(empty).toHaveLength(1);
    expect(empty[0].props.accessibilityHint).toBe('people');
  });
});

it('lists the rows a real profile has', async () => {
  mockProfile = {
    data: { id: 'profile-1', username: 'someone', design: { displayName: 'Someone' } },
    loading: false,
    error: false,
    notFound: false,
    refresh: jest.fn(),
  };
  mockGetUserFollowers.mockResolvedValue({ followers: [{ id: 'u1', username: 'alice' }] });
  const tree = await renderScreen();

  expect(mockGetUserFollowers).toHaveBeenCalledWith('profile-1');
  expect(texts(tree)).toContain('row:alice');
});

it("lists a federated profile's connections from Mention, merged with its origin's", async () => {
  mockProfile = {
    data: {
      id: 'remote-1',
      username: 'someone@example.social',
      isFederated: true,
      design: { displayName: 'Someone' },
    },
    loading: false,
    error: false,
    notFound: false,
    refresh: jest.fn(),
  };
  mockApiGet.mockResolvedValue({
    data: { users: [{ id: 'u2', username: 'bob@bsky.social', name: {} }], hasMore: false },
  });
  const tree = await renderScreen();

  expect(mockApiGet).toHaveBeenCalledWith('/profile/connections/remote-1/followers', undefined);
  expect(mockGetUserFollowers).not.toHaveBeenCalled();
  expect(texts(tree)).toContain('row:bob@bsky.social');
});
