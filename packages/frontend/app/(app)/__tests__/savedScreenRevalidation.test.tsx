jest.mock('@oxy.so/bloom/skeleton', () => require('@/test-support/bloomSkeleton'));
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: ({
    header,
    children,
    bottomBar,
  }: {
    header?: React.ReactNode;
    children?: React.ReactNode;
    bottomBar?: React.ReactNode;
  }) => (
    <>
      {header}
      {children}
      {bottomBar}
    </>
  ),
  // Reselect is Bloom's (covered there); this suite is about the data.
  useScreenReselectHandler: () => {},
}));
import { useEffect, type ReactNode } from 'react';
import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HydratedPost } from '@mention/shared-types';
import enMessages from '@/locales/en.json';
import { queryClient } from '@/lib/queryClient';
import {
  invalidateEngagementLists,
  resetEngagementInvalidation,
} from '@/stores/engagementInvalidation';

/**
 * Saving a post and then OPENING the saved screen must show that post.
 *
 * The failure this covers is invisible from either side on its own: the write
 * reaches the server, the saved screen's query key matches the key the save
 * invalidates, and the screen refetches correctly while it is mounted. What
 * breaks is the case the user actually performs — save from the feed, where the
 * saved screen is NOT mounted, then navigate to it. `invalidateQueries` only
 * REFETCHES active queries; an inactive one is marked stale and left for its
 * next mount to revalidate. Whether that mount revalidates is decided entirely
 * by the client-wide `refetchOnMount`, so the real `QUERY_CLIENT_CONFIG` is the
 * code under test here and is deliberately not replaced with test defaults.
 *
 * Both surfaces share ONE QueryClient, as they do in the app, and the second
 * visit is a real unmount/remount — no reload, no cache reset, no forced
 * refetch. Mocks stop at the module boundary: the HTTP service, the SQLite-backed
 * post store, the window-virtualized list widget, and the SDK/Bloom packages
 * that ship untranspiled TS. The screen's query, the save hook's invalidation
 * and the query client's defaults are all real.
 */

type MessageNode =
  | string
  | number
  | boolean
  | null
  | MessageNode[]
  | { [key: string]: MessageNode };
const messages: { [key: string]: MessageNode } = enMessages;

function mockTranslate(key: string, fallback?: string): string {
  const value = key
    .split('.')
    .reduce<MessageNode | undefined>(
      (node, part) =>
        typeof node === 'object' && node !== null && !Array.isArray(node) ? node[part] : undefined,
      messages,
    );
  return typeof value === 'string' ? value : (fallback ?? key);
}

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockTranslate }),
}));

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn() },
  useRouter: () => ({ push: jest.fn() }),
  usePathname: () => '/saved',
  useLocalSearchParams: () => ({}),
  useFocusEffect: jest.fn(),
  useIsFocused: () => true,
  Link: () => null,
}));

// The header dock is layout, not the code under test.
jest.mock('@oxy.so/bloom/layout', () => ({
  ...jest.requireActual('@oxy.so/bloom/layout'),
  useBottomEdgeInset: () => 0,
  HeaderDockProvider: ({ children }: { children: React.ReactNode }) => children,
  StickySection: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('expo-router/head', () => ({
  ...jest.requireActual('expo-router/head'),
  __esModule: true,
  default: () => null,
}));

const mockAuth = {
  user: { id: 'viewer-1' },
  canUsePrivateApi: true,
  isPrivateApiPending: false,
};

jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));

jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({
    isDark: false,
    colors: {
      border: '#cccccc',
      tertiaryForeground: '#ffffff',
    },
  }),
}));

jest.mock('@oxy.so/bloom/loading', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/loading'),
    Loading: () => <View testID="spinner" />,
  };
});

jest.mock('@oxy.so/bloom/button', () => {
  const { Text, TouchableOpacity } =
    jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/button'),
    Button: ({ children, onPress }: { children?: React.ReactNode; onPress?: () => void }) => (
      <TouchableOpacity accessibilityRole="button" onPress={onPress}>
        <Text>{children}</Text>
      </TouchableOpacity>
    ),
  };
});

jest.mock('@oxy.so/bloom/dialog', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/dialog'),
    Dialog: ({ children }: { children?: React.ReactNode }) => <View>{children}</View>,
    useDialogControl: () => ({ open: jest.fn(), close: jest.fn() }),
  };
});

jest.mock('@oxy.so/bloom/item', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/item'),
    Item: () => <View />,
  };
});

jest.mock('@oxy.so/bloom/search', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/search'),
    Search: () => <View testID="search" />,
  };
});

jest.mock('@oxy.so/bloom/text-field', () => {
  const { TextInput, View } = jest.requireActual<typeof import('react-native')>('react-native');
  const Passthrough = ({ children }: { children?: React.ReactNode }) => <View>{children}</View>;
  return {
    ...jest.requireActual('@oxy.so/bloom/text-field'),
    TextField: Passthrough,
    // Bloom's input takes its setter as either prop; the language's binding
    // hands it `onValueChange`.
    TextFieldInput: ({
      value,
      onChangeText,
      onValueChange,
    }: {
      value?: string;
      onChangeText?: (text: string) => void;
      onValueChange?: (text: string) => void;
    }) => (
      <TextInput testID="text-input" value={value} onChangeText={onValueChange ?? onChangeText} />
    ),
  };
});

jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: jest.fn(),
}));

jest.mock('@oxy.so/bloom/tabs', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  const Context = R.createContext<(mockValue: string) => void>(() => {});
  return {
    ...jest.requireActual('@oxy.so/bloom/tabs'),
    Tabs: ({
      children,
      onValueChange,
    }: {
      children: React.ReactNode;
      onValueChange: (mockValue: string) => void;
    }) => R.createElement(Context.Provider, { value: onValueChange }, children),
    TabsTrigger: ({ value, label }: { value: string; label: string }) => {
      const change = R.useContext(Context);
      return R.createElement(
        RN.Pressable,
        { testID: `tab-${value}`, onPress: () => change(value) },
        R.createElement(RN.Text, null, label),
      );
    },
  };
});

jest.mock('@oxy.so/bloom/fab', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/fab'),
    Fab: () => <View testID="fab" />,
  };
});

jest.mock('@oxy.so/bloom/page-header', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/page-header'),
    PageHeader: ({ title }: { title?: React.ReactNode }) => <Text>{title}</Text>,
  };
});

// The saved list is virtualized against `window` on web. The rows are not the
// code under test — what the screen DERIVES from its query is, so the mock
// renders exactly the post ids it was handed.
jest.mock('@/components/saved/SavedPostsList', () => {
  const { Text, View } = jest.requireActual<typeof import('react-native')>('react-native');
  const { Embed } = jest.requireActual<typeof import('@oxy.so/bloom-language/core')>(
    '@oxy.so/bloom-language/core',
  );
  // A Bloom view is a node factory: the screen draws it with `toElement`.
  return {
    __esModule: true,
    SavedPostsList: ({
      posts,
      empty,
      restorationKey,
    }: {
      posts: { id: string }[];
      empty: React.ReactNode;
      restorationKey?: string;
    }) =>
      Embed(
        <View testID="saved-list" accessibilityLabel={restorationKey}>
          {posts.length === 0 ? empty : null}
          {posts.map((post) => (
            <Text key={post.id}>{`saved:${post.id}`}</Text>
          ))}
        </View>,
      ),
  };
});

// ── The server, and the HTTP boundary in front of it ─────────────────────────

/** Post ids the server currently reports as saved, newest first. */
let mockServerSaved: string[] = [];
/** The viewer's folders as the server stores them. */
let mockServerFolders: string[] = [];
const mockCreateBookmarkFolder = jest.fn(async (name: string) => {
  const folder = name.trim();
  if (!mockServerFolders.includes(folder)) mockServerFolders = [...mockServerFolders, folder];
  return folder;
});

const mockGetSavedPosts = jest.fn(
  async ({ page = 1, limit = 30 }: { page?: number; limit?: number }) => ({
    success: true,
    data: {
      posts: mockServerSaved.map(
        (id) => ({ id, content: { text: id } }) as unknown as HydratedPost,
      ),
      hasMore: false,
      page,
      limit,
    },
  }),
);

jest.mock('@/services/feedService', () => ({
  feedService: {
    getSavedPosts: (...args: [{ page?: number; limit?: number }]) => mockGetSavedPosts(...args),
    getBookmarkFolders: async () => [...mockServerFolders],
    createBookmarkFolder: (name: string) => mockCreateBookmarkFolder(name),
    moveBookmarkToFolder: async () => undefined,
  },
}));

// The real store's contract, reduced to the two things this screen depends on:
// the write is awaited, and a write that lands reports the list it changed. The
// store itself is SQLite-backed, so only that boundary is replaced; that it
// really makes this call is asserted against the actual store in
// `stores/__tests__/engagementInvalidationWiring.test.ts`.
const mockPostsStore = {
  cachePosts: jest.fn(),
  // The row's save command reads the post as the store holds it at press time;
  // these posts were never cached, so it falls back to the row's own copy.
  getPostFromDb: () => null,
  savePost: jest.fn(async ({ postId }: { postId: string }) => {
    mockServerSaved = [postId, ...mockServerSaved];
    invalidateEngagementLists('save');
  }),
  unsavePost: jest.fn(async ({ postId }: { postId: string }) => {
    mockServerSaved = mockServerSaved.filter((id) => id !== postId);
    invalidateEngagementLists('save');
  }),
};

jest.mock('@/stores/postsStore', () => ({
  usePostsStore: Object.assign(
    (selector?: (state: typeof mockPostsStore) => unknown) =>
      selector ? selector(mockPostsStore) : mockPostsStore,
    { getState: () => mockPostsStore },
  ),
}));
jest.mock('@/hooks/usePostShare', () => ({ sharePost: jest.fn() }));

import SavedPostsScreen from '../saved';
import {
  PostInteractionsProvider,
  usePostInteractionsBinding,
  usePostInteractions,
} from '@/components/Feed/postInteractions';
// The subject draws language text, whose Painted leaf reads Bloom's theme from the app's provider.
import { BloomThemeProvider } from '@oxy.so/bloom/theme';

/** The minimum of a post the save command reads: its id and the viewer's flag. */
function rowPost(id: string, isSaved: boolean): HydratedPost {
  return { id, viewerState: { isSaved } } as HydratedPost;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

type JsonNode = TestRenderer.ReactTestRendererJSON | string | null;

function collectText(node: JsonNode | JsonNode[]): string[] {
  if (node === null || node === undefined) return [];
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(collectText);
  return (node.children ?? []).flatMap((child) => collectText(child as JsonNode));
}

function renderedText(renderer: TestRenderer.ReactTestRenderer): string {
  return collectText(renderer.toJSON() as JsonNode | JsonNode[]).join(' | ');
}

async function settle(client: QueryClient, tries = 25): Promise<void> {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    if (client.isFetching() === 0 && client.isMutating() === 0) return;
  }
  throw new Error('React Query never settled');
}

const renderers: TestRenderer.ReactTestRenderer[] = [];

/**
 * The app's OWN client — the module singleton `app/_layout.tsx` mounts, built
 * from the real shared defaults. Substituting a client with test defaults would
 * remove the thing this file exists to protect, and a second client would not be
 * the one `postsStore` invalidates.
 */
function appClient(): QueryClient {
  return queryClient;
}

/** Open the saved screen, as a navigation would: a fresh mount. */
async function openSavedScreen(client: QueryClient): Promise<TestRenderer.ReactTestRenderer> {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <BloomThemeProvider fonts={false}>
        {
          <QueryClientProvider client={client}>
            <SavedPostsScreen />
          </QueryClientProvider>
        }
      </BloomThemeProvider>,
    );
  });
  await settle(client);
  renderers.push(renderer);
  return renderer;
}

/** Leave the saved screen. Its query stays cached, and becomes inactive. */
function closeScreen(renderer: TestRenderer.ReactTestRenderer): void {
  act(() => {
    renderer.unmount();
  });
}

/**
 * Save a post from a feed row — the real save command a `PostItem` issues
 * (`usePostInteractions().toggleSave`), with the saved screen nowhere in the tree.
 */
function SignedInFeed({ children }: { children: ReactNode }) {
  return (
    <PostInteractionsProvider>
      <SignedInCommands />
      {children}
    </PostInteractionsProvider>
  );
}

function SignedInCommands() {
  const bind = usePostInteractionsBinding();
  useEffect(() => {
    bind({
      requireSession: () => mockAuth.canUsePrivateApi,
      sendInAllo: jest.fn(),
      openInsights: jest.fn(),
      openCommunityNoteAbout: jest.fn(),
      prefetchProfile: jest.fn(),
    });
    return () => bind(null);
  }, [bind]);
  return null;
}

async function savePostFromFeed(client: QueryClient, postId: string): Promise<void> {
  let toggleSave: (() => Promise<void>) | undefined;

  function FeedRow() {
    const interactions = usePostInteractions();
    toggleSave = () => interactions.toggleSave(rowPost(postId, false), 'for_you');
    return null;
  }

  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <BloomThemeProvider fonts={false}>
        {
          <QueryClientProvider client={client}>
            <SignedInFeed>
              <FeedRow />
            </SignedInFeed>
          </QueryClientProvider>
        }
      </BloomThemeProvider>,
    );
  });

  await act(async () => {
    await toggleSave?.();
  });
  await settle(client);

  act(() => {
    renderer.unmount();
  });
}

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.user = { id: 'viewer-1' };
  resetEngagementInvalidation();
  mockServerSaved = [];
  mockServerFolders = [];
});

afterEach(() => {
  for (const renderer of renderers.splice(0)) {
    act(() => {
      renderer.unmount();
    });
  }
  // One shared client across the file, as in the app. Clearing it isolates the
  // cases from each other and disarms the real config's 30-minute
  // garbage-collection timers, which would otherwise outlive the run.
  queryClient.clear();
});

describe('saved screen revalidation after a save', () => {
  it('restores the same viewer layout identity without sharing it with another account', async () => {
    const client = appClient();
    const firstVisit = await openSavedScreen(client);
    const firstKey = firstVisit.root.findByProps({ testID: 'saved-list' }).props.accessibilityLabel;
    expect(firstKey).toEqual(expect.any(String));
    closeScreen(firstVisit);

    mockAuth.user = { id: 'viewer-2' };
    const otherViewer = await openSavedScreen(client);
    expect(
      otherViewer.root.findByProps({ testID: 'saved-list' }).props.accessibilityLabel,
    ).not.toBe(firstKey);
    closeScreen(otherViewer);

    mockAuth.user = { id: 'viewer-1' };
    const returnVisit = await openSavedScreen(client);
    expect(returnVisit.root.findByProps({ testID: 'saved-list' }).props.accessibilityLabel).toBe(
      firstKey,
    );
  });

  it('shows a post saved from the feed on the next visit, with no reload', async () => {
    const client = appClient();
    mockServerSaved = ['post-existing'];

    // First visit: the viewer already has one saved post.
    const firstVisit = await openSavedScreen(client);
    expect(renderedText(firstVisit)).toContain('saved:post-existing');
    closeScreen(firstVisit);

    // Back on the feed, the viewer saves another post.
    await savePostFromFeed(client, 'post-new');
    expect(mockPostsStore.savePost).toHaveBeenCalledWith({ postId: 'post-new' }, 'for_you');
    expect(mockServerSaved).toContain('post-new');

    // Second visit — a plain navigation, not a reload.
    const secondVisit = await openSavedScreen(client);
    expect(renderedText(secondVisit)).toContain('saved:post-new');
    expect(renderedText(secondVisit)).toContain('saved:post-existing');
  });

  it('drops a post unsaved from the feed on the next visit, with no reload', async () => {
    const client = appClient();
    mockServerSaved = ['post-a', 'post-b'];

    const firstVisit = await openSavedScreen(client);
    expect(renderedText(firstVisit)).toContain('saved:post-a');
    closeScreen(firstVisit);

    let toggleSave: (() => Promise<void>) | undefined;
    function FeedRow() {
      const interactions = usePostInteractions();
      toggleSave = () => interactions.toggleSave(rowPost('post-a', true));
      return null;
    }
    let feedRenderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      feedRenderer = TestRenderer.create(
        <BloomThemeProvider fonts={false}>
          {
            <QueryClientProvider client={client}>
              <SignedInFeed>
                <FeedRow />
              </SignedInFeed>
            </QueryClientProvider>
          }
        </BloomThemeProvider>,
      );
    });
    await act(async () => {
      await toggleSave?.();
    });
    await settle(client);
    act(() => {
      feedRenderer.unmount();
    });

    const secondVisit = await openSavedScreen(client);
    expect(renderedText(secondVisit)).not.toContain('saved:post-a');
    expect(renderedText(secondVisit)).toContain('saved:post-b');
  });

  it('serves the cached list without a request when nothing invalidated it', async () => {
    const client = appClient();
    mockServerSaved = ['post-existing'];

    const firstVisit = await openSavedScreen(client);
    closeScreen(firstVisit);
    expect(mockGetSavedPosts).toHaveBeenCalledTimes(1);

    // No write happened, and the list is still inside its own `staleTime`, so
    // reopening the screen must paint from cache and spend no request. This is
    // the property a blanket "always refetch" would destroy.
    const secondVisit = await openSavedScreen(client);
    expect(mockGetSavedPosts).toHaveBeenCalledTimes(1);
    expect(renderedText(secondVisit)).toContain('saved:post-existing');
  });
});

/**
 * OxyHQ/Mention#1124: "New folder" showed the folder's tab, and a reload took it
 * away — it only ever lived in the screen's memory.
 */
describe('creating an empty folder', () => {
  it('creates it on the server, so it survives a reload before anything is filed in it', async () => {
    const client = appClient();
    const firstVisit = await openSavedScreen(client);

    await act(async () => {
      firstVisit.root.findByProps({ testID: 'text-input' }).props.onChangeText('QA-empty-20260925');
    });
    const create = firstVisit.root
      .findAll(
        (node) =>
          node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function',
      )
      .find((node) => collectText(node.children as unknown as JsonNode[]).includes('Create'));
    await act(async () => {
      create?.props.onPress();
    });
    await settle(client);

    expect(mockCreateBookmarkFolder).toHaveBeenCalledWith('QA-empty-20260925');
    expect(renderedText(firstVisit)).toContain('QA-empty-20260925');
    closeScreen(firstVisit);

    // A reload: nothing in memory survives, only what the server kept.
    client.clear();
    const afterReload = await openSavedScreen(client);
    expect(renderedText(afterReload)).toContain('QA-empty-20260925');
  });
});
