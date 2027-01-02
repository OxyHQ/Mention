import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { ReactNode } from 'react';
import type { ProfileData } from '@/hooks/useProfileData';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import ProfilePreview from '../ProfilePreview';

let mockProfile: ProfileData | null;
let mockViewer: string | undefined;
let mockEpoch: number;
let mockDark: boolean;
let mockSupervised: boolean;
let mockLoading: boolean;
let mockNotFound: boolean;
let mockLayoutPending: boolean;
const mockPush = jest.fn();
const mockOpen = jest.fn();
const mockClose = jest.fn();
const mockMutuals = jest.fn();
const mockCheck = jest.fn();
const mockUnmute = jest.fn();
const mockMute = jest.fn();
const mockToast = jest.fn();
const mockFollow = jest.fn();
const mockUnfollow = jest.fn();
const mockApi = jest.fn();
const mockServices = {
  http: { getSessionEpoch: () => mockEpoch },
  follows: { mutuals: mockMutuals },
};

jest.mock('@/hooks/useProfileData', () => ({
  useProfileData: () => ({
    data: mockProfile,
    loading: mockLoading,
    notFound: mockNotFound,
    layoutPending: mockLayoutPending,
  }),
}));
jest.mock('@/hooks/useSupervisionState', () => ({
  useSupervisionState: () => ({ ready: true, supervised: mockSupervised }),
}));
jest.mock('@/lib/accountScope', () => ({ currentAccountId: () => mockViewer ?? null }));
jest.mock('@/utils/api', () => ({ api: { get: (...args: unknown[]) => mockApi(...args) } }));
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => ({ push: mockPush }),
  Link: 'Link',
}));
jest.mock('@/utils/openExternalLink', () => ({ openExternalLink: (url: string) => mockOpen(url) }));
jest.mock('@/components/ProfileHoverCard', () => ({ ProfileHoverCard: 'NestedCard' }));
jest.mock('@/components/Trust/AccountTrustBadge', () => ({ AccountTrustBadge: 'Trust' }));
jest.mock('@/components/AccountBadge', () => ({ AccountBadge: 'Marker' }));
jest.mock('@/components/ui/AccountAvatarGroup', () => ({ AccountAvatarGroup: 'Mutuals' }));
jest.mock('@/stores/feedRankingInvalidation', () => ({ notifyFeedRankingChanged: jest.fn() }));
jest.mock('@/components/Profile/ProfileChatButton', () => ({ ProfileChatButton: 'Chat' }));
jest.mock('@/services/feedService', () => ({
  feedService: {
    followFederatedActor: (id: string) => mockFollow(id),
    unfollowFederatedActor: (id: string) => mockUnfollow(id),
  },
}));
jest.mock('@/services/muteService', () => ({
  muteService: {
    checkMuted: (...args: unknown[]) => mockCheck(...args),
    muteUser: (...args: unknown[]) => mockMute(...args),
    unmuteUser: (...args: unknown[]) => mockUnmute(...args),
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  FollowButton: 'Follow',
  useAuth: () => ({
    user: mockViewer ? { id: mockViewer } : undefined,
    canUsePrivateApi: !!mockViewer,
    isAuthenticated: !!mockViewer,
    oxyServices: mockServices,
  }),
}));
jest.mock('@oxy.so/bloom/hover-card', () => ({ HoverCardContent: 'Panel' }));
jest.mock('@oxy.so/bloom/user-hover-card', () => ({
  UserHoverCard: (props: {
    badge?: ReactNode;
    bio?: ReactNode;
    action?: ReactNode;
    footer?: ReactNode;
  }) =>
    jest
      .requireActual('react')
      .createElement('Person', props, props.badge, props.bio, props.action, props.footer),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/icons/OxyVolumeMute', () => ({ OxyVolumeMute: 'MuteIcon' }));
jest.mock('@oxy.so/bloom/theme', () => ({
  BloomColorScope: 'Scope',
  useTheme: () => ({ isDark: mockDark }),
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { count: number }) =>
      params?.count ? `${key}:${params.count}` : key,
  }),
}));

const person: ProfileData = {
  id: 'profile',
  username: 'river',
  name: { displayName: 'River' },
  trustScore: 98,
  design: {
    displayName: 'River',
    avatar: 'face',
    color: '#376',
    bannerUrl: 'https://cloud.oxy.so/photo?variant=w1280',
    bannerDarkUrl: 'https://cloud.oxy.so/night?variant=w1280',
  },
  followersCount: 28,
  followingCount: 0,
  isFollowing: true,
};
let tree: ReactTestRenderer;
let client: QueryClient;
const all = (name: string) => tree.root.findAll((node) => String(node.type) === name);
const card = () => all('Person')[0];
const button = () => all('Button')[0];
const settle = async () => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(25);
  });
};
async function render(again = false) {
  const panel = (
    <QueryClientProvider client={client}>
      <ProfilePreview username="river" onNavigate={mockClose} />
    </QueryClientProvider>
  );
  await act(async () => {
    if (again) tree.update(panel);
    else tree = create(panel);
  });
  await settle();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockViewer = 'viewer';
  mockEpoch = 1;
  mockDark = mockLoading = mockSupervised = mockLayoutPending = mockNotFound = false;
  mockProfile = person;
  mockMutuals.mockResolvedValue({ total: 0, mutuals: [] });
  mockCheck.mockResolvedValue(false);
  mockUnmute.mockResolvedValue(true);
  mockMute.mockResolvedValue(true);
  mockFollow.mockResolvedValue({});
  mockUnfollow.mockResolvedValue({});
});
afterEach(() => {
  act(() => tree?.unmount());
  client.clear();
  jest.useRealTimers();
});

it('keeps one card during loading, paints the active banner and profile seed, and never requests a chart', async () => {
  mockProfile = null;
  mockLoading = true;
  await render();
  const shell = card();
  expect(shell.props).toMatchObject({ cover: '', loading: true, animateIn: false });
  expect(all('Panel')[0].props).toMatchObject({ padded: false, label: 'river' });
  expect(mockCheck).not.toHaveBeenCalled();
  mockProfile = person;
  mockLoading = false;
  await render(true);
  expect(card()).toBe(shell);
  expect(card().props).toMatchObject({
    cover: 'https://cloud.oxy.so/photo?variant=w640',
    avatar: 'face',
    username: 'river',
    displayName: 'River',
  });
  expect(all('Scope')[0].props).toMatchObject({ seed: '#337766', asChild: true });
  expect(all('Trust')[0].props).toMatchObject({
    accountId: 'profile',
    score: 98,
    size: 16,
    interactive: false,
  });
  expect(all('Marker')[0].props.size).toBe(16);
  expect(card().props.footer).toBeNull();
  expect(all('Chat')[0].props).toMatchObject({
    handle: 'river',
    compact: true,
    onNavigate: mockClose,
  });
  expect(all('Follow')[0].props).toMatchObject({ initiallyFollowing: true, verb: 'follow' });
  mockDark = true;
  await render(true);
  expect(card().props.cover).toBe('https://cloud.oxy.so/night?variant=w640');
  mockProfile = {
    ...person,
    design: {
      displayName: 'River',
      color: 'amber',
      bannerUrl: 'https://media.example/x?variant=w1280',
    },
  };
  await render(true);
  expect(card().props.cover).toBe('https://media.example/x?variant=w1280');
  expect(all('Scope')[0].props.colorPreset).toBe('yellow');
  mockDark = false;
  mockProfile = {
    ...person,
    design: { displayName: 'River', bannerDarkUrl: 'https://media.example/dark' },
  };
  await render(true);
  expect(card().props.cover).toBe('');
  expect(mockApi).not.toHaveBeenCalled();
});

it('opens community counts in display order, preserves true zeroes and drops unknown remote counts', async () => {
  mockProfile = { ...person, kind: 'community' };
  await render();
  expect(all('Follow')[0].props.verb).toBe('join');
  expect(card().props.stats).toEqual([
    { label: 'profile.following', value: '0', onPress: expect.any(Function) },
    { label: 'profile.members', value: '28', onPress: expect.any(Function) },
  ]);
  card().props.stats[0].onPress();
  card().props.stats[1].onPress();
  mockProfile = {
    ...person,
    isFederated: true,
    instance: 'remote.test',
    actorUri: 'https://remote.test/river',
    followingCount: undefined,
  };
  await render(true);
  expect(card().props.username).toBe('river@remote.test');
  expect(card().props.stats).toEqual([
    { label: 'profile.followers', value: '28', onPress: expect.any(Function) },
  ]);
  card().props.onPressProfile();
  card().props.stats[0].onPress();
  expect(mockPush.mock.calls).toEqual([
    ['/@river/following'],
    ['/@river/followers'],
    ['/@river@remote.test'],
    ['/@river@remote.test/followers'],
  ]);
  expect(mockClose).toHaveBeenCalledTimes(4);
  expect(mockFollow).not.toHaveBeenCalled();
  expect(mockUnfollow).not.toHaveBeenCalled();
  all('Follow')[0].props.onFollowChange(true);
  // Oxy's seed changes on every mounted profile when the accepted write settles.
  mockProfile = { ...mockProfile, isFollowing: true };
  await render(true);
  expect(mockFollow).toHaveBeenCalledTimes(1);
  all('Follow')[0].props.onFollowChange(false);
  expect(mockUnfollow).toHaveBeenCalledTimes(1);
  mockViewer = 'different-reader';
  all('Follow')[0].props.onFollowChange(true);
  expect(mockFollow).toHaveBeenCalledTimes(1);
  expect(mockFollow).toHaveBeenCalledWith('https://remote.test/river');
  expect(mockUnfollow).toHaveBeenCalledWith('https://remote.test/river');
});

it('clamps linked bios without nested previews and closes on internal and external navigation', async () => {
  mockProfile = {
    ...person,
    bio: 'Hi [@Sam](sam) and @sam@remote.test #garden https://example.test/',
  };
  await render();
  expect(card().props.bio.props.numberOfLines).toBe(3);
  expect(all('NestedCard')).toHaveLength(0);
  expect(all('Link').map((node) => node.props.href)).toEqual([
    '/@sam',
    '/@sam@remote.test',
    '/hashtag/garden',
  ]);
  const stopPropagation = jest.fn();
  for (const link of all('Link')) link.props.onPress({ stopPropagation });
  const url = tree.root.findAll(
    (node) => node.props.children === 'https://example.test/' && !!node.props.onPress,
  )[0];
  url.props.onPress();
  expect(mockOpen).toHaveBeenCalledWith('https://example.test/');
  expect(mockClose).toHaveBeenCalledTimes(4);
  expect(stopPropagation).toHaveBeenCalledTimes(3);
});

it('shows a two-line mutuals footer only for a readable sample and opens In common', async () => {
  mockMutuals.mockResolvedValue({
    total: 5,
    mutuals: [
      { id: 'a', name: { displayName: 'A' } },
      { id: 'b', name: { displayName: 'B' } },
    ],
  });
  await render();
  expect(mockMutuals).toHaveBeenCalledWith('profile', { limit: 3, offset: 0 });
  expect(all('Mutuals')[0].props.total).toBe(5);
  expect(card().props.footer.props.accessibilityLabel).toBe('profile.followedBy.many:3');
  expect(tree.root.findAll((node) => node.props.numberOfLines === 2).length).toBeGreaterThan(0);
  card().props.footer.props.onPress();
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect(mockPush).toHaveBeenCalledWith('/@river/in-common');
  mockViewer = undefined;
  await render(true);
  expect(card().props.footer).toBeNull();
  expect(mockMutuals).toHaveBeenCalledTimes(1);
});

it.each(['self', 'guest', 'supervised', 'blocked'])(
  'guards viewer-only actions and reads on a %s preview',
  async (condition) => {
    if (condition === 'self') mockViewer = person.id;
    if (condition === 'guest') mockViewer = undefined;
    if (condition === 'supervised') mockSupervised = true;
    if (condition === 'blocked') mockProfile = { ...person, isBlockedBy: true };
    await render();
    expect(mockMutuals).not.toHaveBeenCalled();
    expect(mockCheck).not.toHaveBeenCalled();
    expect(card().props.footer).toBeNull();
    expect(all('Follow')).toHaveLength(condition === 'guest' ? 1 : 0);
    expect(all('Chat')).toHaveLength(condition === 'guest' ? 1 : 0);
    if (condition === 'supervised' || condition === 'blocked')
      expect(card().props.stats).toEqual([]);
  },
);

it.each([true, false])(
  'ends loading after a failed lookup (notFound=%s) and keeps the original link',
  async (notFound) => {
    mockProfile = null;
    mockNotFound = notFound;
    await render();
    expect(card().props.loading).toBe(false);
    expect(card().props.bio).toBe(notFound ? 'profile.notFound.title' : 'profile.loadFailed');
    card().props.onPressProfile();
    expect(mockPush).toHaveBeenCalledWith('/@river');
    expect(mockCheck).not.toHaveBeenCalled();
    expect(mockMutuals).not.toHaveBeenCalled();
  },
);

it('does not flash hidden counts while the private design is loading', async () => {
  mockLayoutPending = true;
  await render();
  expect(card().props.stats).toEqual([]);
  mockLayoutPending = false;
  mockProfile = { ...person, privacy: { profileVisibility: 'followers_only' } };
  await render(true);
  expect(card().props.stats).toEqual([]);
});

it('unmutes only on press, suppresses duplicates, updates the setting and permits a guarded undo', async () => {
  mockCheck.mockResolvedValue(true);
  await render();
  expect(button().props.accessibilityLabel).toBe('settings.privacy.mutedAccounts.unmute');
  expect(mockUnmute).not.toHaveBeenCalled();
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const press = button().props.onPress;
  await act(async () => {
    await Promise.all([press(), press()]);
  });
  await settle();
  expect(mockUnmute).toHaveBeenCalledTimes(1);
  expect(mockUnmute).toHaveBeenCalledWith('profile', 'viewer');
  expect(button()).toBeUndefined();
  expect(invalidate).toHaveBeenCalledWith({
    queryKey: viewerQueryKeys.mutedAccounts('viewer'),
    exact: true,
  });
  const undo = mockToast.mock.calls[0][1].action.onClick;
  await act(async () => {
    await Promise.all([undo(), undo()]);
  });
  await settle();
  expect(mockMute).toHaveBeenCalledWith('profile', 'viewer');
  expect(mockMute).toHaveBeenCalledTimes(1);
  expect(button()).toBeDefined();
  await act(async () => {
    await button().props.onPress();
  });
  const previousSessionUndo = mockToast.mock.calls.at(-1)?.[1].action.onClick;
  mockEpoch++;
  await act(async () => {
    await previousSessionUndo();
  });
  expect(mockMute).toHaveBeenCalledTimes(1);
});

it('keeps the mark on refusal and ignores a late answer from the previous session', async () => {
  mockCheck.mockResolvedValue(true);
  mockUnmute.mockResolvedValueOnce(false);
  await render();
  await act(async () => {
    await button().props.onPress();
  });
  expect(mockToast).toHaveBeenCalledWith('settings.privacy.mutedAccounts.unmuteFailed', {
    type: 'error',
  });
  mockUnmute.mockImplementationOnce(async () => {
    mockViewer = 'someone-else';
    return true;
  });
  await act(async () => {
    await button().props.onPress();
  });
  expect(mockToast).toHaveBeenCalledTimes(1);
});
