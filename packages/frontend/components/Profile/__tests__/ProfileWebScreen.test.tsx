import 'react-native-gesture-handler/jestSetup';
import TestRenderer, { act } from 'react-test-renderer';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { toElement } from '@oxy.so/bloom-language';
import { ProfileWebScreen } from '../ProfileWebScreen.bloom';

// The `[username]` routes' screen: MentionProfile's ProfileScreen with the web's slots filled
// (what ProfileChromeFrame.web and ProfileScreen(.web).tsx did). The tab routes, the canonical
// address, the host's tabs, the session, the head.

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockAsk = jest.fn();
const mockShare = jest.fn();
let mockUser: { id: string; username: string } | null = { id: 'me', username: 'me' };

jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: mockBack }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: mockUser, canUsePrivateApi: false }),
  useFollow: () => ({ isFollowing: false }),
}));
jest.mock('../hooks/usePersonProfileHost', () => ({
  usePersonProfileHost: () => ({
    askAlia: mockAsk,
    categoryLabel: () => undefined,
    share: mockShare,
    shareUrl: (username: string) => `https://mention.org/@${username}`,
    openSettings: jest.fn(),
    canonical: (account: { kind?: string }, handle: string) =>
      account.kind === 'channel' ? `/c/${handle}` : undefined,
    token: 'tok',
    language: 'en',
  }),
}));
jest.mock('@/components/auth/useAccountEntry', () => ({
  useAccountEntry: () => ({ signInAccount: jest.fn() }),
}));
jest.mock('../hooks/usePoke', () => ({
  usePoke: () => ({ poked: false, loading: false, toggle: jest.fn() }),
}));
jest.mock('../hooks/useSubscription', () => ({
  useSubscription: () => ({ subscribed: false, loading: false, toggle: jest.fn() }),
}));
jest.mock('../hooks/useOperatesAccount', () => ({ useOperatesAccount: () => false }));
jest.mock('../hooks/useFederatedFollowSync', () => ({ useFederatedFollowSync: () => undefined }));
jest.mock('../hooks/useJustFollowed', () => ({ useJustFollowed: () => false }));
jest.mock('@/hooks/useOpenInAllo', () => ({ useOpenInAllo: () => jest.fn() }));
jest.mock('@oxy.so/allo-sdk/links', () => ({ alloDirectMessageLinks: (id: string) => ({ id }) }));
jest.mock('@/components/FollowButton', () => ({ FollowButton: () => null }));
jest.mock('@/components/suggestions/LazySuggestedUsers', () => ({ SuggestedUsers: () => null }));
jest.mock('@/hooks/useSupervisionState', () => ({
  useSupervisionState: () => ({ ready: true, isError: false, supervised: false }),
}));
jest.mock('@/components/SupervisedFeatureGate', () => ({
  SupervisedFeatureGate: ({ children }: { children: unknown }) => children,
}));
jest.mock('@/components/Fediverse/FediverseInfoDialog', () => ({ showFediverseInfo: jest.fn() }));
jest.mock('@/components/Feed/PostItem', () => ({ __esModule: true, default: 'PostItem' }));
jest.mock('@/components/Feed/index', () => ({ Feed: 'Feed' }));
jest.mock('../pinnedPostQuery', () => ({
  usePinnedPost: () => ({ post: undefined, pending: false, refresh: jest.fn() }),
}));
jest.mock('@/hooks/useReselectReloadKey', () => ({ useReselectReloadKey: () => 0 }));
jest.mock('@/components/SEO', () => ({ SEO: 'SEO' }));
jest.mock('@/hooks/useProfileSEOPolicy', () => ({
  useProfileSEOPolicy: () => ({ detailsAllowed: true, server: undefined, robots: 'index,follow' }),
}));
jest.mock('@/config', () => ({
  API_URL: 'https://api.test',
  WEB_BASE_URL: 'https://mention.org',
}));
jest.mock('../ProfileTabs', () => ({ ProfileJobs: () => null }));
jest.mock('../ProfileExperience', () => ({ ProfileExperience: () => null }));
jest.mock('@/components/sharedRouteScreens', () => ({ LazyProfileShop: 'LazyProfileShop' }));
jest.mock('@/hooks/useCommunitiesPreview', () => ({ useCommunitiesPreview: () => false }));

const user = {
  id: 'u1',
  username: 'nate',
  name: { displayName: 'Nate' },
  createdAt: '2020-03-01T00:00:00.000Z',
  _count: { followers: 12, following: 3 },
};
let profile: Record<string, unknown> = user;
/** The publisher's lanes with a tab (`GET /lanes?ownerId=`). */
let lanes: { id: string; name: string }[] = [];
/** The API refuses the bearer (a lapsed session). */
let refuseBearer = false;
const requests: { path: string; headers: Record<string, string> }[] = [];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  jest.clearAllMocks();
  requests.length = 0;
  profile = user;
  lanes = [];
  refuseBearer = false;
  mockUser = { id: 'me', username: 'me' };
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    requests.push({
      path: `${url.origin}${url.pathname}`,
      headers: { ...(init?.headers as object) },
    });
    const bearer = Object.keys((init?.headers as object) ?? {}).some(
      (k) => k.toLowerCase() === 'authorization',
    );
    if (refuseBearer && bearer)
      return new Response('{"error":"unauthorized"}', {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    const body =
      url.pathname === '/profile/by-handle'
        ? { profile }
        : url.pathname.startsWith('/profile/design/')
          ? { data: { oxyUserId: 'u1', privacy: { profileVisibility: 'public' } } }
          : url.pathname === '/feed/mtn'
            ? { data: { items: [], nextCursor: null } }
            : url.pathname === '/lanes'
              ? { data: lanes }
              : {};
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
});

type Props = Parameters<typeof ProfileWebScreen>[0];

async function draw(props: Partial<Props> = {}) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <GestureHandlerRootView>
        {toElement(ProfileWebScreen({ username: '@nate', ...props } as Props))}
      </GestureHandlerRootView>,
    );
  });
  for (let i = 0; i < 20; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  return tree;
}

const strip = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.find((n) => typeof n.props.onValueChange === 'function' && 'value' in n.props);

const web: Partial<Props> = {
  tabsAsRoutes: true,
  feedTabs: ['posts', 'replies', 'likes', 'reposts', 'mentions'],
};

describe('ProfileWebScreen', () => {
  it("reads the profile with the reader's session from the app's API", async () => {
    await draw(web);
    const read = requests.find((r) => r.path === 'https://api.test/profile/by-handle');
    expect(read).toBeDefined();
    const headers = Object.fromEntries(
      Object.entries(read?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    expect(headers.authorization).toBe('Bearer tok');
    expect(headers['accept-language']).toBe('en');
  });

  it('reads the page signed out when the API refuses a lapsed session, never the error', async () => {
    refuseBearer = true;
    const tree = await draw(web);
    const reads = requests.filter((r) => r.path === 'https://api.test/profile/by-handle');
    expect(reads).toHaveLength(2);
    const lower = (h: Record<string, string>) =>
      Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
    expect(lower(reads[1].headers).authorization).toBeUndefined();
    expect(lower(reads[1].headers)['accept-language']).toBe('en');
    const texts = tree.root
      .findAll((n) => typeof n.props.children === 'string')
      .map((n) => n.props.children as string);
    expect(texts).toContain('Nate');
    expect(texts).not.toContain('Something went wrong');
  });

  it("draws the web's feed tabs with the app's Feed, and reads no posts itself", async () => {
    const tree = await draw({ ...web, tab: 'replies' });
    const feed = tree.root.findByType('Feed' as never);
    expect(feed.props).toMatchObject({ type: 'replies', userId: 'u1', hideHeader: true });
    expect(requests.some((r) => r.path.endsWith('/feed/mtn'))).toBe(false);
  });

  it("reads a lane's own feed on its posts tab", async () => {
    const tree = await draw({ ...web, laneId: 'L1' });
    const feed = tree.root.findByType('Feed' as never);
    expect(feed.props.userId).toBeUndefined();
    expect(feed.props.filters).toEqual({ laneId: 'L1' });
  });

  it("pushes another tab's route on the web; posts is the bare profile", async () => {
    const tree = await draw({ ...web, tab: 'replies' });
    await act(async () => strip(tree).props.onValueChange('media'));
    expect(mockPush).toHaveBeenCalledWith('/@nate/media');
    await act(async () => strip(tree).props.onValueChange('posts'));
    expect(mockPush).toHaveBeenCalledWith('/@nate');
    mockPush.mockClear();
    // The tab shown, pressed again: a jump to the strip, no route.
    await act(async () => strip(tree).props.onValueChange('replies'));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("switches in place, with React Native's own rows, off the web and on the You tab", async () => {
    for (const props of [{}, { ...web, isRootTab: true }]) {
      mockPush.mockClear();
      const tree = await draw(props);
      await act(async () => strip(tree).props.onValueChange('media'));
      expect(mockPush).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();
      tree.unmount();
    }
  });

  it("splices the publisher's lanes after Posts, read signed out, each its own route", async () => {
    lanes = [
      { id: 'L1', name: 'Essays' },
      { id: 'L2', name: 'Notes' },
    ];
    const tree = await draw(web);
    const read = requests.find((r) => r.path === 'https://api.test/lanes');
    expect(read).toBeDefined();
    const lower = Object.fromEntries(
      Object.entries(read?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    expect(lower.authorization).toBeUndefined();
    const texts = strip(tree)
      .findAll((n) => typeof n.props.children === 'string')
      .map((n) => n.props.children as string);
    const posts = texts.indexOf('Posts');
    expect(texts.indexOf('Essays')).toBeGreaterThan(posts);
    expect(texts.indexOf('Notes')).toBeGreaterThan(texts.indexOf('Essays'));
    expect(texts.indexOf('Replies')).toBeGreaterThan(texts.indexOf('Notes'));
    // Another's profile: no Lanes.
    expect(texts).not.toContain('Lanes');
    await act(async () => strip(tree).props.onValueChange('lane:L2'));
    expect(mockPush).toHaveBeenCalledWith('/@nate/lane/L2');
  });

  it('selects the lane its route names, and switches lanes in place on the You tab', async () => {
    lanes = [{ id: 'L1', name: 'Essays' }];
    const routed = await draw({ ...web, laneId: 'L1' });
    expect(strip(routed).props.value).toBe('lane:L1');
    routed.unmount();
    mockUser = { id: 'u1', username: 'nate' };
    const root = await draw({ ...web, isRootTab: true });
    await act(async () => strip(root).props.onValueChange('lane:L1'));
    expect(mockPush).not.toHaveBeenCalled();
    const feed = root.root.findByType('Feed' as never);
    expect(feed.props).toMatchObject({
      type: 'posts',
      userId: undefined,
      filters: { laneId: 'L1' },
    });
  });

  it("ends the reader's own strip with Lanes, which opens the lane management", async () => {
    mockUser = { id: 'u1', username: 'nate' };
    const tree = await draw(web);
    const texts = strip(tree)
      .findAll((n) => typeof n.props.children === 'string')
      .map((n) => n.props.children as string);
    expect(texts[texts.length - 1]).toBe('Lanes');
    await act(async () => strip(tree).props.onValueChange('manage-lanes'));
    expect(mockPush).toHaveBeenCalledWith('/lanes');
    expect(strip(tree).props.value).toBe('posts');
  });

  it('sends a channel on /@handle to /c/handle', async () => {
    profile = { ...user, kind: 'channel' };
    await draw(web);
    expect(mockReplace).toHaveBeenCalledWith('/c/nate');
  });

  it("opens the connections and the about page as the account's own routes", async () => {
    const tree = await draw(web);
    const followers = tree.root.find(
      (n) =>
        typeof n.props.onPress === 'function' &&
        n.findAll((c) => c.props.children === 'Followers').length > 0,
    );
    await act(async () => followers.props.onPress());
    expect(mockPush).toHaveBeenCalledWith('/@nate/followers');
  });

  it('draws the web\'s "…" menu (#2325) with the account\'s address, its about route and the share', async () => {
    const tree = await draw(web);
    const menu = tree.root.find(
      (n) =>
        n.props.shareUrl === 'https://mention.org/@nate' && n.props.aboutHref === '/@nate/about',
    );
    await act(async () => menu.props.onShare());
    expect(mockShare).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1', username: 'nate' }));
  });

  it("heads the page with the account's SEO", async () => {
    const tree = await draw(web);
    const seo = tree.root.findByType('SEO' as never);
    expect(seo.props.title).toBe('Nate (@nate) on Mention');
    expect(seo.props.url).toBe('https://mention.org/@nate');
  });
});
