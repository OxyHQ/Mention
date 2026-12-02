import type React from 'react';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import type { PostUser } from '@mention/shared-types';
import { EngagementList } from '../EngagementList.bloom';
import { toElement } from '@oxy.so/bloom-language';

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
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockPush }),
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

// A listed person nobody has resolved is drawn by `OriginPersonRow`
// (`EngagementListOrigin.test.tsx`); its follow control needs the SDK.
jest.mock('@/components/search/ExternalActorFollowButton', () => ({
  ExternalActorFollowButton: () => null,
}));
jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: jest.fn(),
}));
jest.mock('@oxy.so/bloom/typography', () => ({
  ...jest.requireActual('@oxy.so/bloom/typography'),
  Text: () => null,
}));

// Header/close/loading/empty-state are chrome — render nothing.
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/list', () => ({
  ...jest.requireActual('@oxy.so/bloom/list'),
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
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'),
  PageHeader: () => null,
}));
jest.mock('@oxy.so/bloom/button', () => ({
  ...jest.requireActual('@oxy.so/bloom/button'),
  Button: () => null,
}));
jest.mock('@oxy.so/bloom/icons', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons'),
  RiCloseLine: () => null,
}));
jest.mock('@oxy.so/bloom/loading', () => ({
  ...jest.requireActual('@oxy.so/bloom/loading'),
  Loading: () => null,
}));
const mockEmptyState = jest.fn();
jest.mock('@/components/common/EmptyState.bloom', () => ({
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
        toElement(EngagementList({ postId: 'post-1', type: 'reposts', onClose: jest.fn() })),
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
        toElement(EngagementList({ postId: 'post-1', type: 'likes', onClose: jest.fn() })),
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
      toElement(EngagementList({ postId: 'failed-post', type: 'likes', onClose: jest.fn() })),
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
      toElement(EngagementList({ postId: 'navigation-post', type: 'likes', onClose, onNavigate })),
    );
  });
  await flush();
  await act(async () => mockProfilePresses[0]?.());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onNavigate).toHaveBeenCalledTimes(1);
  expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(onNavigate.mock.invocationCallOrder[0]);
  await act(async () => renderer?.unmount());
});
