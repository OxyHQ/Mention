import type React from 'react';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import type { PostUser } from '@mention/shared-types';
import EngagementList from '../EngagementList';
import LikesPage from '@/app/(app)/p/[id]/likes';
import RepostsPage from '@/app/(app)/p/[id]/reposts';
import { signInAs, signOutForTests } from '@/test-support/accountScope';

/**
 * Regression harness for the "likes/boosts list shows every engager as
 * 'Unknown user'" bug.
 *
 * The engagement endpoints (`GET /posts/:id/likes` and `.../boosts`) return the
 * canonical Oxy {@link PostUser} per engager — `username` + structured
 * `name.displayName` (same shape as `post.user`). A refactor (`c7184d5b`) moved
 * the backend to that shape but LEFT this sheet reading the old flat fields
 * (`item.handle`, `item.displayName`), which do not exist on a `PostUser`. Every
 * row was handed `{ handle: undefined, name: { displayName: undefined } }`, so
 * `ProfileCard` fell back to "Unknown user" for BOTH local and federated
 * engagers — regardless of whether Oxy resolved them.
 *
 * The sheet must forward the PostUser fields (`username` / `name`) so a real
 * display name renders, and a federated engager with no display name renders its
 * `@user@domain` handle. This test reproduces `ProfileCard`'s own label decision
 * so a re-broken field mapping renders "Unknown user" here exactly as it does in
 * the app.
 */

// A faithful copy of `getNormalizedUserHandle` from `@oxy.so/core` (local users
// resolve to `username`; federated to `username@instance`). `@oxy.so/core` is not
// transformed in this suite, so it is mocked — but with the REAL logic, so the
// federated handle path is genuinely exercised.
function mockNormalizeHandlePart(value?: string | null): string | null {
  const trimmed = value?.trim().replace(/^@+/, '');
  if (!trimmed || /[/?#]/.test(trimmed)) return null;
  return trimmed;
}
function mockNormalizedHandle(
  user:
    | {
        username?: string | null;
        handle?: string | null;
        instance?: string | null;
        isFederated?: boolean | null;
        federation?: { domain?: string | null } | null;
      }
    | null
    | undefined,
): string | null {
  const username = mockNormalizeHandlePart(user?.username ?? user?.handle);
  if (!username) return null;
  const isFederated = user?.isFederated === true;
  const instance = mockNormalizeHandlePart(user?.instance ?? user?.federation?.domain);
  if (isFederated && instance && !username.includes('@')) return `${username}@${instance}`;
  return username;
}

jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (user: unknown) =>
    mockNormalizedHandle(user as Parameters<typeof mockNormalizedHandle>[0]),
}));

const mockPush = jest.fn();
let mockId: string | string[] = 'post-1';
let mockEpoch = 1;
let mockViewer: string | null;
let mockPending = false;
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useLocalSearchParams: () => ({ id: mockId }),
  Redirect: 'Redirect',
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockViewer ? { id: mockViewer } : undefined,
    canUsePrivateApi: !!mockViewer,
    isAuthResolved: true,
    isPrivateApiPending: mockPending,
    oxyServices: { http: { getSessionEpoch: () => mockEpoch } },
  }),
  OxyAuthPrompt: 'Prompt',
}));

const mockGetPostLikes = jest.fn();
const mockGetPostReposts = jest.fn();
jest.mock('@/services/feedService', () => ({
  feedService: {
    getPostLikes: (...args: unknown[]) => mockGetPostLikes(...args),
    getPostReposts: (...args: unknown[]) => mockGetPostReposts(...args),
  },
}));

jest.mock('@oxy.so/core/logger', () => ({
  ...jest.requireActual('@oxy.so/core/logger'),
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

// Header/close/loading/empty-state are chrome — render nothing.
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/list', () => ({
  VirtualList: ({
    data,
    renderItem,
    ListEmptyComponent,
  }: {
    data: PostUser[];
    renderItem: (info: { item: PostUser }) => React.ReactNode;
    ListEmptyComponent: React.ReactNode;
  }) => (data.length ? data.map((item) => renderItem({ item })) : ListEmptyComponent),
}));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/icons', () => ({ RiCloseLine: () => null }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
const mockEmptyState = jest.fn();
jest.mock('@/components/common/EmptyState', () => ({
  EmptyState: (props: unknown) => {
    mockEmptyState(props);
    return null;
  },
}));
const mockProfilePresses: Array<() => void> = [];

// The skeleton list stands in for the loading branch; render nothing so only the
// real (loaded) rows show up in the tree.
jest.mock('@/components/ProfileCard', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  // Faithful reproduction of ProfileCard's primary-label decision: a real display
  // name wins; otherwise the `@handle`; otherwise "Unknown user".
  const ProfileCard = ({
    profile,
    onPress,
  }: {
    profile: Record<string, unknown>;
    onPress: () => void;
  }) => {
    mockProfilePresses.push(onPress);
    const handle =
      mockNormalizedHandle(profile as Parameters<typeof mockNormalizedHandle>[0]) ?? '';
    const name = profile.name as { displayName?: string } | undefined;
    const displayName = name?.displayName?.trim();
    const primaryLabel = displayName || (handle ? `@${handle}` : 'Unknown user');
    mockCapturedProfiles.push(profile);
    return <RNText>{primaryLabel}</RNText>;
  };
  return {
    ProfileCard,
    ProfileCardSkeletonList: () => null,
  };
});

const mockCapturedProfiles: Record<string, unknown>[] = [];

/** A federated booster with NO display name — must render its @user@domain handle. */
const federatedEngager: PostUser = {
  id: 'fed-1',
  username: 'gargron@mastodon.social',
  name: {},
  avatar: '6a2d8cba75125544a42f285d',
  verified: false,
  isFederated: true,
  instance: 'mastodon.social',
  federation: { domain: 'mastodon.social' },
};

/** A local engager with a real display name. */
const localEngager: PostUser = {
  id: 'loc-1',
  username: 'oxy',
  name: { displayName: 'Oxy' },
  avatar: '69b85ff8a08af16d4b87155e',
  verified: true,
};

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function renderedTexts(renderer: TestRenderer.ReactTestRenderer): string[] {
  return renderer.root
    .findAllByType(Text)
    .map((node) => node.props.children)
    .filter((child): child is string => typeof child === 'string');
}

describe('EngagementList — canonical PostUser rendering', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCapturedProfiles.length = 0;
    mockProfilePresses.length = 0;
  });

  it('renders the boosts list from canonical PostUser objects — real name and federated handle, never "Unknown user"', async () => {
    mockGetPostReposts.mockResolvedValue({
      users: [federatedEngager, localEngager],
      hasMore: false,
      nextCursor: undefined,
      totalCount: 2,
    });

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <EngagementList postId="post-1" type="reposts" onClose={jest.fn()} />,
      );
    });
    await flush();

    const texts = renderedTexts(renderer);

    // The end-user outcome: a local engager shows its display name, a federated
    // engager with no display name shows its @user@domain handle.
    expect(texts).toContain('Oxy');
    expect(texts).toContain('@gargron@mastodon.social');
    // The exact regression: no row degrades to the neutral placeholder.
    expect(texts).not.toContain('Unknown user');

    // Structural guard: the sheet forwards the PostUser identity fields
    // (`username` + structured `name`), not the old flat `{ handle, displayName }`
    // — the latter left `username` undefined, which is what produced "Unknown user".
    const fed = mockCapturedProfiles.find((p) => p.id === 'fed-1');
    expect(fed?.username).toBe('gargron@mastodon.social');
    expect(fed?.name).toEqual({});
    expect(fed?.instance).toBe('mastodon.social');
    expect((fed?.federation as { domain?: string } | undefined)?.domain).toBe('mastodon.social');

    const local = mockCapturedProfiles.find((p) => p.id === 'loc-1');
    expect((local?.name as { displayName?: string } | undefined)?.displayName).toBe('Oxy');
    expect(local?.username).toBe('oxy');
  });

  it('likes list uses the same canonical shape', async () => {
    mockGetPostLikes.mockResolvedValue({
      users: [federatedEngager],
      hasMore: false,
      nextCursor: undefined,
      totalCount: 1,
    });

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <EngagementList postId="post-1" type="likes" onClose={jest.fn()} />,
      );
    });
    await flush();

    expect(mockGetPostLikes).toHaveBeenCalledWith('post-1', undefined);
    expect(renderedTexts(renderer)).toContain('@gargron@mastodon.social');
    expect(renderedTexts(renderer)).not.toContain('Unknown user');
  });
});

it('retains the error and retry state instead of showing an empty list after a failed request', async () => {
  mockGetPostLikes.mockRejectedValueOnce(new Error('offline'));
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(
      <EngagementList postId="failed-post" type="likes" onClose={jest.fn()} />,
    );
  });
  await flush();
  expect(mockEmptyState).toHaveBeenLastCalledWith(
    expect.objectContaining({ error: expect.objectContaining({ onRetry: expect.any(Function) }) }),
  );
  await act(async () => renderer?.unmount());
});

it('navigates through the originating panel after closing the supporting list', async () => {
  mockGetPostLikes.mockResolvedValue({ users: [localEngager], hasMore: false });
  mockProfilePresses.length = 0;
  const onClose = jest.fn();
  const onNavigate = jest.fn();
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(
      <EngagementList
        postId="navigation-post"
        type="likes"
        onClose={onClose}
        onNavigate={onNavigate}
      />,
    );
  });
  await flush();
  await act(async () => mockProfilePresses[0]?.());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onNavigate).toHaveBeenCalledTimes(1);
  expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(onNavigate.mock.invocationCallOrder[0]);
  await act(async () => renderer?.unmount());
});

describe('direct engagement links', () => {
  let tree: TestRenderer.ReactTestRenderer;
  beforeEach(() => {
    jest.clearAllMocks();
    mockId = 'linked-post';
    mockProfilePresses.length = 0;
    mockViewer = 'first';
    mockPending = false;
    signInAs(mockViewer);
  });
  afterEach(() => {
    act(() => tree?.unmount());
    signOutForTests();
  });

  it.each([
    { Page: LikesPage, read: mockGetPostLikes, kind: 'likes' },
    { Page: RepostsPage, read: mockGetPostReposts, kind: 'reposts' },
  ])(
    'keeps $kind private until sign-in and pushes the selected profile',
    async ({ Page, read }) => {
      read.mockResolvedValue({ users: [localEngager], hasMore: false });
      mockViewer = null;
      signInAs(null);
      await act(async () => {
        tree = TestRenderer.create(<Page />);
      });
      expect(tree.root.findAll((node) => String(node.type) === 'Prompt')).toHaveLength(1);
      mockViewer = 'second';
      mockPending = true;
      await act(async () => {
        tree.update(<Page />);
      });
      mockPending = false;
      await act(async () => {
        tree.update(<Page />);
      });
      expect(mockGetPostLikes).not.toHaveBeenCalled();
      expect(mockGetPostReposts).not.toHaveBeenCalled();
      await act(async () => signInAs(mockViewer));
      expect(read).toHaveBeenCalledWith('linked-post', undefined);
      expect(renderedTexts(tree)).toContain('Oxy');
      await act(async () => mockProfilePresses[0]?.());
      expect(mockPush).toHaveBeenCalledWith('/@oxy');
    },
  );

  it('drops the old list and any outstanding page on session replacement', async () => {
    let finish!: (value: unknown) => void;
    mockGetPostLikes
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce({ users: [federatedEngager], hasMore: false });
    await act(async () => {
      tree = TestRenderer.create(<LikesPage />);
    });
    await act(async () => {
      signInAs('second');
      mockEpoch++;
      signInAs('first');
    });
    await act(async () => finish({ users: [localEngager], hasMore: false }));
    expect(mockGetPostLikes).toHaveBeenCalledTimes(2);
    expect(renderedTexts(tree)).toContain('@gargron@mastodon.social');
    expect(renderedTexts(tree)).not.toContain('Oxy');
  });

  it('does not request an invalid ID or reinterpret a repost link as a composer', async () => {
    mockId = ['one', 'two'];
    await act(async () => {
      tree = TestRenderer.create(<RepostsPage />);
    });
    expect(tree.root.find((node) => String(node.type) === 'Redirect').props.href).toBe('/');
    expect(mockGetPostReposts).not.toHaveBeenCalled();
  });
});
