// The topic context notice has its own tests; this screen only places it.
jest.mock('@/components/TopicContext/TopicContextNotices.bloom', () => ({
  TopicContextNotices: () => null,
}));
jest.mock('@oxy.so/bloom/agent-avatar', () => ({
  parseAvatarCharacter: jest.requireActual(
    require('node:path').join(
      require.resolve('@oxy.so/bloom/package.json'),
      '../src/agent-avatar/character.ts',
    ),
  ).parseAvatarCharacter,
  avatarCharacterInColor: jest.requireActual(
    require('node:path').join(
      require.resolve('@oxy.so/bloom/package.json'),
      '../src/agent-avatar/character.ts',
    ),
  ).avatarCharacterInColor,
  useAvatarRendererCapabilities: () => ({ sharedLiveRendering: true }),
}));
jest.mock('@oxy.so/bloom/skeleton', () => require('@/test-support/bloomSkeleton'));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: { error: jest.fn() } }));
jest.mock('@/hooks/useSupervisionState', () => ({
  useSupervisionState: () => ({ ready: true, supervised: false, isError: false }),
}));
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import SearchScreen from '@/app/(app)/search/index';
import { searchService, type SearchAllSource, type SearchResults } from '@/services/searchService';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

/**
 * The "All" tab keeps its skeleton until the parallel requests settle.
 * These cases hold the posts source open to check the transition.
 */

// ── Module boundaries ───────────────────────────────────────────────────────
// Everything the screen renders that is not the search itself is a stub: the
// question is WHICH sections are on screen, not how each card looks.

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string | { defaultValue?: string }) =>
      typeof fallback === 'string' ? fallback : (fallback?.defaultValue ?? key),
  }),
}));

jest.mock('expo-router', () => ({
  useRouter: () => jest.requireMock('expo-router').router,
  router: { push: jest.fn(), setParams: jest.fn() },
  useLocalSearchParams: () => ({ q: 'rust' }),
  useIsFocused: () => true,
}));

let mockViewerId: string | undefined = 'viewer-1';
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    canUsePrivateApi: Boolean(mockViewerId),
    user: mockViewerId ? { id: mockViewerId } : null,
  }),
}));

jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (profile?: { username?: string }) => profile?.username,
}));

// The service's transports. Every source is stubbed on `searchService` below;
// these only have to load.
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn() },
  publicClient: { get: jest.fn() },
  isUnauthorizedError: () => false,
}));
jest.mock('@/lib/oxyServices', () => ({ oxyServices: { httpService: { get: jest.fn() } } }));
jest.mock('@/services/feedService', () => ({ feedService: { getSavedPosts: jest.fn() } }));
jest.mock('@/utils/storage', () => ({
  Storage: {
    get: jest.fn(async () => null),
    set: jest.fn(async () => true),
    remove: jest.fn(async () => true),
  },
}));

jest.mock('@/hooks/useDismissKeyboardOnBlur', () => ({
  useDismissKeyboardOnBlur: () => undefined,
}));
jest.mock('@/hooks/useExternalActorResolve', () => ({ useExternalActorResolve: () => null }));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...require('@/test-support/bloomTokenStyles'),
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000' }) }),
}));

function mockStub(name: string) {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  const Stub = (props: { children?: import('react').ReactNode }) => (
    <RNText testID={name}>{props.children ?? null}</RNText>
  );
  Stub.displayName = name;
  return Stub;
}

jest.mock('@oxy.so/bloom/page-header', () => ({
  PageHeader: ({ accessory }: { accessory?: import('react').ReactNode }) => accessory ?? null,
}));
jest.mock('@oxy.so/bloom/layout', () => ({
  HeaderDockProvider: ({ children }: { children: import('react').ReactNode }) => children,
  StickySection: ({ children }: { children: import('react').ReactNode }) => children,
  useScrollOffset: () => null,
}));
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: ({
    header,
    children,
  }: {
    header?: import('react').ReactNode;
    children?: import('react').ReactNode;
  }) => (
    <>
      {header}
      {children}
    </>
  ),
}));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: mockStub('loading') }));
jest.mock('@oxy.so/bloom/tabs', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Tabs: ({
      children,
      onValueChange,
    }: {
      children: React.ReactNode;
      onValueChange: (id: string) => void;
    }) => (
      <RNText testID="tabs" onPress={() => onValueChange('lists')}>
        {children}
      </RNText>
    ),
    TabsTrigger: mockStub('tab'),
  };
});
jest.mock('@oxy.so/bloom/search', () => {
  const React_ = jest.requireActual<typeof import('react')>('react');
  const { TextInput } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Search: React_.forwardRef<unknown, { value: string; onSubmitEditing?: () => void }>(
      (props, ref) => (
        <TextInput
          ref={ref as never}
          value={props.value}
          onSubmitEditing={props.onSubmitEditing}
          testID="search-box"
        />
      ),
    ),
  };
});
jest.mock('@/components/SEO', () => ({ SEO: () => null }));
jest.mock('@/components/search/PostSearchFilterChips', () => ({
  PostSearchFilterChips: () => null,
}));
jest.mock('@/components/Error.bloom', () => {
  // `Error`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ Error: mockStub('error') }))() as Record<string, unknown>;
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
jest.mock('@/components/common/EmptyState.bloom', () => ({ EmptyState: mockStub('empty') }));
jest.mock('@/components/widgets/TrendsWidget', () => ({ TrendsWidget: mockStub('trends-widget') }));
jest.mock('@/components/search/ExternalActorFollowButton', () => ({
  ExternalActorFollowButton: mockStub('follow'),
}));
jest.mock('@/components/Feed/PostItem', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    __esModule: true,
    default: ({ post }: { post: { id: string } }) => (
      <RNText testID={`post-${post.id}`}>{post.id}</RNText>
    ),
  };
});
jest.mock('@/components/ProfileCard', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ProfileCard: ({ profile }: { profile: { username: string } }) => (
      <RNText testID={`profile-${profile.username}`}>{profile.username}</RNText>
    ),
    ProfileCardSkeletonList: mockStub('profile-skeleton'),
  };
});
jest.mock('@/components/FeedCard', () => ({
  FeedCard: mockStub('feed'),
  FeedCardSkeleton: mockStub('feed-skeleton'),
}));
jest.mock('@/components/ListCard', () => ({ ListCard: mockStub('list') }));
jest.mock('@/components/StarterPackCard', () => ({
  StarterPackCard: mockStub('pack'),
  StarterPackCardSkeleton: mockStub('pack-skeleton'),
}));

interface MockListProps {
  data: readonly unknown[];
  renderItem: (info: { item: unknown }) => import('react').ReactNode;
  keyExtractor: (item: unknown) => string;
  ListHeaderComponent?: import('react').ReactNode;
}

jest.mock('@oxy.so/bloom/list', () => {
  const React_ = jest.requireActual<typeof import('react')>('react');
  return {
    VirtualList: (props: MockListProps) => (
      <>
        {props.ListHeaderComponent}
        {props.data.map((item) => (
          <React_.Fragment key={props.keyExtractor(item)}>
            {props.renderItem({ item })}
          </React_.Fragment>
        ))}
      </>
    ),
  };
});

// ── Sources ─────────────────────────────────────────────────────────────────

const PEOPLE: SearchResults = {
  users: [{ id: 'u-1', username: 'rustacean' } as never],
};
const OVERVIEW: SearchResults = {
  hashtags: [{ tag: 'rustlang', count: 12 } as never],
  feeds: [],
  lists: [],
  starterPacks: [],
};
const POSTS: SearchResults = { posts: [{ id: 'p-1' } as never] };

/** The posts source's answer, released by the test. */
let releasePosts: (value: SearchResults) => void = () => undefined;

beforeEach(() => {
  mockViewerId = 'viewer-1';
  jest.spyOn(searchService, 'getSearchHistory').mockResolvedValue([]);
  jest.spyOn(searchService, 'searchAllSource').mockImplementation((source: SearchAllSource) => {
    switch (source) {
      case 'users':
        return Promise.resolve(PEOPLE);
      case 'overview':
        return Promise.resolve(OVERVIEW);
      case 'saved':
        return Promise.resolve({ saved: [] });
      case 'posts':
        return new Promise<SearchResults>((resolve) => {
          releasePosts = resolve;
        });
    }
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function renderScreen(): Promise<{ renderer: ReactTestRenderer; client: QueryClient }> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>
        <SearchScreen />
      </QueryClientProvider>,
    );
  });
  await settle();
  return { renderer, client };
}

/** Let resolved sources reach the screen (React Query notifies on a timer tick). */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function has(renderer: ReactTestRenderer, testID: string): boolean {
  return renderer.root.findAll((node) => node.props.testID === testID).length > 0;
}

it('searches public lists from the Lists tab for a signed-out viewer', async () => {
  mockViewerId = undefined;
  const searchLists = jest.spyOn(searchService, 'searchListsPage').mockResolvedValue({
    lists: [{ id: 'public-list', title: 'Rust list' }],
    hasMore: false,
    nextOffset: 20,
  });
  const { renderer } = await renderScreen();
  await act(async () => renderer.root.findByProps({ testID: 'tabs' }).props.onPress());
  await settle();
  expect(searchLists).toHaveBeenCalledWith('rust', 0, expect.any(AbortSignal), true);
  act(() => renderer.unmount());
});

function text(renderer: ReactTestRenderer): string {
  return renderer.root
    .findAll((node) => typeof node.props.children === 'string')
    .map((node) => node.props.children as string)
    .join(' ');
}

describe('the All search tab', () => {
  it('keeps the skeleton and search controls while any source is pending', async () => {
    const { renderer, client } = await renderScreen();

    expect(has(renderer, 'search-box')).toBe(true);
    expect(has(renderer, 'tabs')).toBe(true);
    expect(has(renderer, 'list-skeleton')).toBe(true);
    expect(has(renderer, 'profile-rustacean')).toBe(false);
    expect(text(renderer)).not.toContain('Hashtags');
    expect(has(renderer, 'post-p-1')).toBe(false);
    expect(has(renderer, 'loading')).toBe(false);
    expect(has(renderer, 'search-refreshing')).toBe(false);

    await act(async () => {
      renderer.unmount();
    });
    client.clear();
  });

  it('replaces the skeleton with all available sections together', async () => {
    const { renderer, client } = await renderScreen();

    await act(async () => {
      releasePosts(POSTS);
    });
    await settle();

    expect(has(renderer, 'post-p-1')).toBe(true);
    expect(has(renderer, 'profile-rustacean')).toBe(true);
    expect(text(renderer)).toContain('Hashtags');
    expect(has(renderer, 'list-skeleton')).toBe(false);
    expect(has(renderer, 'search-refreshing')).toBe(false);

    await act(async () => {
      renderer.unmount();
    });
    client.clear();
  });

  it('shows the available sections when one source fails', async () => {
    const search = jest.mocked(searchService.searchAllSource);
    const original = search.getMockImplementation();
    search.mockImplementation((source, ...args) => {
      if (source === 'posts') return Promise.reject(new Error('posts unavailable'));
      if (!original) throw new Error('Missing search source fixtures');
      return original(source, ...args);
    });
    const { renderer, client } = await renderScreen();

    expect(has(renderer, 'list-skeleton')).toBe(false);
    expect(has(renderer, 'profile-rustacean')).toBe(true);
    expect(text(renderer)).toContain('Hashtags');
    expect(has(renderer, 'error')).toBe(false);

    act(() => renderer.unmount());
    client.clear();
  });

  it('asks each source on its own, once', async () => {
    const { renderer, client } = await renderScreen();

    const asked = (searchService.searchAllSource as jest.Mock).mock.calls
      .map(([source]) => source)
      .sort();
    expect(asked).toEqual(['overview', 'posts', 'saved', 'users']);

    await act(async () => {
      renderer.unmount();
    });
    client.clear();
  });
});

it('omits the redundant search row while preserving results, history suggestions and Enter', async () => {
  (searchService.getSearchHistory as jest.Mock).mockResolvedValue(['rust guide']);
  const add = jest
    .spyOn(searchService, 'addToSearchHistory')
    .mockResolvedValue(['rust', 'rust guide']);
  const { renderer, client } = await renderScreen();
  await act(async () => releasePosts(POSTS));
  await settle();

  expect(text(renderer)).not.toContain('Search for');
  expect(text(renderer)).toContain('rust guide');
  expect(has(renderer, 'profile-rustacean')).toBe(true);
  await act(async () => {
    renderer.root.findByProps({ testID: 'search-box' }).props.onSubmitEditing();
    await Promise.resolve();
  });
  expect(add).toHaveBeenCalledWith('rust', 'viewer-1');
  act(() => renderer.unmount());
  client.clear();
});

it.each(['onClearText', 'onChangeText'])(
  'clears the URL query when the input clears through %s',
  async (event) => {
    const { renderer, client } = await renderScreen();
    const router = jest.requireMock('expo-router').router;
    router.setParams.mockClear();
    const input = renderer.root.findAll((node) => typeof node.props[event] === 'function')[0];
    if (!input) throw new Error('Search input missing');
    act(() => input.props[event](''));
    expect(router.setParams).toHaveBeenCalledWith({ q: '' });
    act(() => renderer.unmount());
    client.clear();
  },
);

it('does not restore old history into the query cache after a viewer reset', async () => {
  let resolve!: (value: string[]) => void;
  jest.spyOn(searchService, 'addToSearchHistory').mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { renderer, client } = await renderScreen();
  act(() => {
    renderer.root.findByProps({ testID: 'search-box' }).props.onSubmitEditing();
  });
  expect(resolve).toBeDefined();
  client.clear();
  await searchService.clearSearchHistory('viewer-1');
  const key = viewerQueryKeys.searchHistory('viewer-1');
  client.setQueryData(key, ['new session']);
  await act(async () => {
    resolve(['private old']);
    await Promise.resolve();
  });
  expect(client.getQueryData(key)).toEqual(['new session']);
  act(() => renderer.unmount());
});

it('rejects a submit callback captured before reset, and permits a fresh callback', async () => {
  const add = jest.spyOn(searchService, 'addToSearchHistory').mockResolvedValue(['new']);
  const { renderer } = await renderScreen();
  const oldSubmit = renderer.root.findByProps({ testID: 'search-box' }).props.onSubmitEditing;
  await act(async () => {
    await searchService.clearSearchHistory('viewer-1');
    await searchService.clearSearchHistory('viewer-b');
  });
  act(() => oldSubmit());
  expect(add).not.toHaveBeenCalled();
  await act(async () => {
    renderer.root.findByProps({ testID: 'search-box' }).props.onSubmitEditing();
    await Promise.resolve();
  });
  expect(add).toHaveBeenCalledWith('rust', 'viewer-1');
  act(() => renderer.unmount());
});

it('rejects a guest callback captured before sign-in without deleting guest history', async () => {
  mockViewerId = undefined;
  const add = jest.spyOn(searchService, 'addToSearchHistory').mockResolvedValue(['guest']);
  const { renderer } = await renderScreen();
  const oldSubmit = renderer.root.findByProps({ testID: 'search-box' }).props.onSubmitEditing;
  act(() => searchService.invalidateSearchHistory());
  act(() => oldSubmit());
  expect(add).not.toHaveBeenCalled();
  await act(async () => {
    renderer.root.findByProps({ testID: 'search-box' }).props.onSubmitEditing();
    await Promise.resolve();
  });
  expect(add).toHaveBeenCalledWith('rust', undefined);
  act(() => renderer.unmount());
});
