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
import { VirtualList } from '@oxy.so/bloom/list';
import { Tabs } from '@oxy.so/bloom/tabs';
import { Button } from '@oxy.so/bloom/button';
import { Chip } from '@oxy.so/bloom/chip';
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@oxy.so/bloom/dropdown-menu';

import SearchScreen from '@/app/(app)/search/index';
import SearchWithQuery from '@/app/(app)/search/[query]';
import { searchService, type SearchAllSource, type SearchResults } from '@/services/searchService';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

/**
 * The "All" search tab renders each section as its source answers.
 *
 * Issue #1140: signed in, the screen showed nothing for 8–10s. People and
 * hashtags were ready in well under a second; the posts search took 3–7s, and
 * the tab was one query awaiting all four sources, so everything waited for it.
 * These cases hold the posts source open and check what the viewer sees.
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

let mockParams: Record<string, string | string[]> = {};
jest.mock('expo-router', () => ({
  useRouter: () => jest.requireMock('expo-router').router,
  router: { push: jest.fn(), setParams: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => true,
}));

let mockViewerId: string | undefined = 'viewer-1';
let mockPrivateReady = true;
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    canUsePrivateApi: Boolean(mockViewerId) && mockPrivateReady,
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
jest.mock('@/hooks/useTrendNavigation', () => ({
  useTrendNavigation: () => ({ navigateToTrend: jest.fn() }),
}));

jest.mock('@/stores/trendsStore', () => {
  const state = {
    trends: [],
    hiddenTrendIds: [],
    isLoading: false,
    hasFetched: true,
    error: null,
    fetchTrends: () => undefined,
    startPolling: () => 'subscription',
    stopPolling: () => undefined,
  };
  return { useTrendsStore: (select: (value: typeof state) => unknown) => select(state) };
});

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
  PageHeader: ({ accessory, tabs }: { accessory?: React.ReactNode; tabs?: React.ReactNode }) => (
    <>
      {accessory}
      {tabs}
    </>
  ),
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
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/chip', () => ({ Chip: 'Chip', ChipRow: 'ChipRow' }));
jest.mock('@oxy.so/bloom/dropdown-menu', () => ({
  DropdownMenu: 'DropdownMenu',
  DropdownMenuContent: 'DropdownMenuContent',
  DropdownMenuLabel: 'DropdownMenuLabel',
  DropdownMenuRadioGroup: 'DropdownMenuRadioGroup',
  DropdownMenuRadioItem: 'DropdownMenuRadioItem',
  DropdownMenuSeparator: 'DropdownMenuSeparator',
  DropdownMenuTrigger: 'DropdownMenuTrigger',
}));
jest.mock('@/components/watch/watchScreens', () => ({
  VideoSearchResult: ({ post, onOpen }: { post: { id: string }; onOpen: () => void }) => {
    const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
    return <Text testID={`video-${post.id}`} onPress={onOpen} />;
  },
}));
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
jest.mock('@/components/Error', () => ({ Error: mockStub('error') }));
jest.mock('@/components/TopicContext/TopicContextNotices', () => ({
  TopicContextNotices: mockStub('topic-context'),
}));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: mockStub('empty') }));
jest.mock('@/components/trending/TrendItemRow', () => ({ TrendItemRow: mockStub('trend') }));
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
  ListFooterComponent?: import('react').ReactNode;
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
        {props.ListFooterComponent}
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
  mockParams = { q: 'rust' };
  mockPrivateReady = true;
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

describe('video search', () => {
  const request = jest.requireMock('@/utils/api').authenticatedClient.get as jest.Mock;
  const empty = { data: { posts: [], hasMore: false } };
  beforeEach(() => {
    request.mockReset().mockResolvedValue(empty);
    mockParams.tab = 'videos';
  });

  async function rerender(renderer: ReactTestRenderer, client: QueryClient) {
    await act(async () =>
      renderer.update(
        <QueryClientProvider client={client}>
          <SearchScreen />
        </QueryClientProvider>,
      ),
    );
    await settle();
  }

  it('keeps the requested tab when normalizing a path and ignores unknown tabs', async () => {
    mockParams = {
      query: '  rust  ',
      tab: 'videos',
      duration: 'medium',
      orientation: 'invalid',
      uploadDate: ['week', 'month'],
      sort: 'relevance',
      cursor: 'untrusted',
    };
    const router = jest.requireMock('expo-router').router;
    let redirect!: ReactTestRenderer;
    await act(async () => {
      redirect = TestRenderer.create(<SearchWithQuery />);
    });
    expect(router.replace).toHaveBeenCalledWith({
      pathname: '/search',
      params: { q: 'rust', tab: 'videos', duration: 'medium' },
    });
    act(() => redirect.unmount());
    mockParams = { q: 'rust', tab: 'unknown' };
    const { renderer, client } = await renderScreen();
    expect(renderer.root.findByType(Tabs).props.value).toBe('all');
    expect(request).not.toHaveBeenCalled();
    mockParams = { q: 'new query', tab: 'videos' };
    await rerender(renderer, client);
    expect(renderer.root.findByType(Tabs).props.value).toBe('videos');
    expect(request).toHaveBeenLastCalledWith('/search', {
      params: { type: 'posts', query: 'new query', mediaType: 'video' },
      signal: expect.any(AbortSignal),
    });
    act(() => renderer.unmount());
    client.clear();
  });

  it('ignores an unfinished keystroke when a link replaces the query before the debounce', async () => {
    const { renderer, client } = await renderScreen();
    jest.useFakeTimers();
    try {
      const input = renderer.root.findAll(
        (node) => typeof node.props.onChangeText === 'function',
      )[0];
      act(() => input.props.onChangeText('unfinished'));
      mockParams = { q: 'ocean', tab: 'videos' };
      await act(async () =>
        renderer.update(
          <QueryClientProvider client={client}>
            <SearchScreen />
          </QueryClientProvider>,
        ),
      );
      await act(async () => jest.advanceTimersByTimeAsync(1000));
      expect(renderer.root.findByProps({ testID: 'search-box' }).props.value).toBe('ocean');
      expect(request.mock.calls.map(([, { params }]) => params.query)).toEqual(['rust', 'ocean']);
    } finally {
      act(() => renderer.unmount());
      client.clear();
      jest.useRealTimers();
    }
  });

  it('keeps the opened video search in the address without recording unfinished terms', async () => {
    mockParams = { q: 'rust' };
    const router = jest.requireMock('expo-router').router;
    router.setParams.mockClear();
    const remember = jest.spyOn(searchService, 'addToSearchHistory').mockResolvedValue(['rust']);
    request.mockResolvedValueOnce({ data: { posts: [{ id: 'first' }] } });
    const { renderer, client } = await renderScreen();
    await act(async () => renderer.root.findByType(Tabs).props.onValueChange('videos'));
    await settle();
    const input = renderer.root.findAll((node) => typeof node.props.onChangeText === 'function')[0];
    act(() => input.props.onChangeText('unfinished'));
    expect(router.setParams).not.toHaveBeenCalled();
    expect(remember).not.toHaveBeenCalled();
    await act(async () => renderer.root.findByProps({ testID: 'video-first' }).props.onPress());
    expect(remember).toHaveBeenCalledWith('rust', 'viewer-1');
    expect(router.setParams).toHaveBeenCalledWith({ q: 'rust', tab: 'videos' });
    act(() => renderer.unmount());
    client.clear();
  });

  it('restores only valid filters, follows another link and removes cleared parameters', async () => {
    const router = jest.requireMock('expo-router').router;
    router.setParams.mockClear();
    jest.spyOn(searchService, 'addToSearchHistory').mockResolvedValue(['rust']);
    mockParams = {
      q: 'rust',
      tab: 'videos',
      duration: 'medium',
      sort: 'views',
      orientation: 'vertical',
      uploadDate: 'week',
    };
    const { renderer, client } = await renderScreen();
    const base = { query: 'rust', type: 'posts', mediaType: 'video' };
    expect(request.mock.calls[0][1].params).toEqual({
      ...base,
      duration: 'medium',
      sort: 'views',
      orientation: 'vertical',
      uploadDate: 'week',
    });
    expect(renderer.root.findAllByType(Chip)).toHaveLength(4);
    mockParams = {
      q: 'rust',
      tab: 'videos',
      sort: 'relevance',
      duration: 'invalid',
      orientation: ['vertical', 'landscape'],
      uploadDate: 'month',
      cursor: 'untrusted',
    };
    await rerender(renderer, client);
    expect(request.mock.calls[1][1].params).toEqual({ ...base, uploadDate: 'month' });
    expect(renderer.root.findAllByType(Chip)).toHaveLength(1);
    await act(async () => renderer.root.findByType(Chip).props.onPress());
    await act(async () =>
      renderer.root.findAllByType(DropdownMenuRadioGroup)[3].props.onValueChange('date'),
    );
    expect(router.setParams).not.toHaveBeenCalled();
    await act(async () =>
      renderer.root.findByProps({ testID: 'search-box' }).props.onSubmitEditing(),
    );
    expect(router.setParams.mock.calls[0][0]).toStrictEqual({
      q: 'rust',
      tab: 'videos',
      uploadDate: undefined,
      sort: 'date',
    });
    act(() => renderer.unmount());
    client.clear();
  });

  it('waits for the private API, isolates the reader and cancels an abandoned search', async () => {
    mockViewerId = undefined;
    const { renderer, client } = await renderScreen();
    expect(request).not.toHaveBeenCalled();
    expect(has(renderer, 'empty')).toBe(true);
    mockViewerId = 'viewer-1';
    mockPrivateReady = false;
    await rerender(renderer, client);
    expect(request).not.toHaveBeenCalled();
    mockPrivateReady = true;
    request.mockResolvedValueOnce({ data: { posts: [{ id: 'private' }] } });
    await rerender(renderer, client);
    expect(has(renderer, 'video-private')).toBe(true);
    request.mockImplementationOnce(() => new Promise(() => {}));
    mockViewerId = 'viewer-2';
    await rerender(renderer, client);
    expect(request).toHaveBeenCalledTimes(2);
    expect(has(renderer, 'video-private')).toBe(false);
    const signal = request.mock.calls[1][1].signal;
    await act(async () => renderer.root.findByType(Tabs).props.onValueChange('posts'));
    expect(signal.aborted).toBe(true);
    expect(request.mock.calls[2][1].params).toEqual({ type: 'posts', query: 'rust' });
    act(() => renderer.unmount());
    client.clear();
  });

  it('paginates by opaque cursor, keeps results after a failed page and retries that page', async () => {
    const remember = jest.spyOn(searchService, 'addToSearchHistory').mockResolvedValue(['rust']);
    request
      .mockResolvedValueOnce({
        data: { posts: [{ id: 'first' }], hasMore: true, nextCursor: 'sv1.cursor' },
      })
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValueOnce({ data: { posts: [{ id: 'last' }], hasMore: false } });
    const { renderer, client } = await renderScreen();
    const end = () => renderer.root.findByType(VirtualList).props.onEndReached();
    expect(has(renderer, 'video-first')).toBe(true);
    expect(remember).not.toHaveBeenCalled();
    await act(async () => end());
    await settle();
    expect(has(renderer, 'video-first')).toBe(true);
    expect(request.mock.calls[1][1].params.cursor).toBe('sv1.cursor');
    await act(async () => end());
    expect(request).toHaveBeenCalledTimes(2);
    const retry = renderer.root
      .findAllByType(Button)
      .find((node) => node.props.children === 'common.retry');
    await act(async () => retry?.props.onPress());
    await settle();
    expect(request.mock.calls[2][1].params.cursor).toBe('sv1.cursor');
    expect(has(renderer, 'video-last')).toBe(true);
    await act(async () => end());
    expect(request).toHaveBeenCalledTimes(3);
    await act(async () => renderer.root.findByProps({ testID: 'video-last' }).props.onPress());
    expect(remember).toHaveBeenCalledWith('rust', 'viewer-1');
    act(() => renderer.unmount());
    client.clear();
  });

  it('combines filters, clears individual chips and reuses the cached unfiltered page', async () => {
    const { renderer, client } = await renderScreen();
    const select = async (index: number, value: string) => {
      await act(async () =>
        renderer.root.findAllByType(DropdownMenuRadioGroup)[index].props.onValueChange(value),
      );
      await settle();
    };
    expect(renderer.root.findAllByType(DropdownMenuRadioItem)).toHaveLength(16);
    expect(
      renderer.root.findAllByType(DropdownMenuRadioItem).every((row) => row.props.keepOpen),
    ).toBe(true);
    await select(0, 'week');
    await select(1, 'medium');
    await select(2, 'vertical');
    await select(3, 'views');
    expect(request.mock.calls.at(-1)?.[1].params).toEqual({
      type: 'posts',
      query: 'rust',
      mediaType: 'video',
      duration: 'medium',
      uploadDate: 'week',
      sort: 'views',
      orientation: 'vertical',
    });
    expect(renderer.root.findAllByType(Chip)).toHaveLength(4);
    await act(async () => renderer.root.findAllByType(Chip)[1].props.onPress());
    await settle();
    expect(request.mock.calls.at(-1)?.[1].params).not.toHaveProperty('duration');
    await select(3, 'relevance');
    expect(request.mock.calls.at(-1)?.[1].params).not.toHaveProperty('sort');
    const before = request.mock.calls.length;
    const clear = renderer.root
      .findAllByType(Button)
      .find((node) => node.props.children === 'common.clearAll');
    await act(async () => clear?.props.onPress());
    expect(renderer.root.findAllByType(Chip)).toHaveLength(0);
    expect(request).toHaveBeenCalledTimes(before);
    act(() => renderer.unmount());
    client.clear();
  });
});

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
  it('renders People while the posts search is still pending', async () => {
    const { renderer, client } = await renderScreen();

    expect(has(renderer, 'profile-rustacean')).toBe(true);
    expect(text(renderer)).toContain('People');
    // Hashtags came back with the overview, which did not wait either.
    expect(text(renderer)).toContain('Hashtags');
    // Posts are still on their way: no section yet, no spinner in its place,
    // and the hairline says more is coming.
    expect(has(renderer, 'post-p-1')).toBe(false);
    expect(has(renderer, 'loading')).toBe(false);
    expect(has(renderer, 'search-refreshing')).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
    client.clear();
  });

  it('adds the Posts section when the posts search answers, and drops the hairline', async () => {
    const { renderer, client } = await renderScreen();

    await act(async () => {
      releasePosts(POSTS);
    });
    await settle();

    expect(has(renderer, 'post-p-1')).toBe(true);
    expect(has(renderer, 'profile-rustacean')).toBe(true);
    expect(has(renderer, 'search-refreshing')).toBe(false);

    await act(async () => {
      renderer.unmount();
    });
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
    expect(renderer.root.findAllByProps({ surface: 'search', query: 'rust' })).toHaveLength(1);
    const router = jest.requireMock('expo-router').router;
    router.setParams.mockClear();
    const input = renderer.root.findAll((node) => typeof node.props[event] === 'function')[0];
    if (!input) throw new Error('Search input missing');
    act(() => input.props[event](''));
    expect(router.setParams).toHaveBeenCalledWith({ q: '' });
    expect(has(renderer, 'topic-context')).toBe(false);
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
  await act(async () => {
    client.clear();
    await searchService.clearSearchHistory('viewer-1');
  });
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
