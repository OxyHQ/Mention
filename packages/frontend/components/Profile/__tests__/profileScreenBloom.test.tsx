import 'react-native-gesture-handler/jestSetup';
import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { toElement } from '@oxy.so/bloom-language';
import { ProfileScreen } from '@/Sources/MentionProfile/ProfileScreen.bloom';

// MentionProfile's screen (the profile on Android) drawn on the web: the account, its summary,
// the tab strip and the tab's posts through the caller's row, read with the screen's own client.

const user = {
  id: 'u1',
  username: 'nate',
  name: { displayName: 'Nate' },
  bio: 'Hello',
  createdAt: '2020-03-01T00:00:00.000Z',
  _count: { followers: 12, following: 3 },
};
const author = { id: 'u1', username: 'nate', name: { displayName: 'Nate' }, kind: 'personal' };
// A feed item as `GET /feed/mtn` serves it, with only what the wire always carries.
const post = (id: string) => ({
  id,
  user: author,
  authors: [{ ...author, role: 'owner', status: 'accepted' }],
  content: { text: `post ${id}` },
  attachments: {},
  engagement: { likes: 0, downvotes: 0, reposts: 0, boosts: 0, replies: 0, saves: 0 },
  viewerState: {
    isOwner: false,
    isCollaborator: false,
    collabInvitePending: false,
    isLiked: false,
    isDownvoted: false,
    isReposted: false,
    isBoosted: false,
    isSaved: false,
  },
  permissions: {
    canReply: false,
    canDelete: false,
    canPin: false,
    canViewSources: false,
    canEdit: false,
    canStopSharing: false,
    canViewInsights: false,
  },
  metadata: {
    visibility: 'public',
    replyPermission: ['anyone'],
    reviewReplies: false,
    quotesDisabled: false,
    isPinned: false,
    isEdited: false,
    isSensitive: false,
    isThread: false,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    status: 'published',
  },
});

const calls: string[] = [];
const descriptors: string[] = [];
let profile: Record<string, unknown> = user;
let pinned: unknown = null;
let design: Record<string, unknown> = { oxyUserId: 'u1', postsCount: 2 };
function answer(url: string): unknown {
  const parsed = new URL(url);
  const path = parsed.pathname;
  calls.push(path);
  const descriptor = parsed.searchParams.get('descriptor');
  if (descriptor) descriptors.push(descriptor);
  if (path === '/profile/by-handle') return { profile };
  if (path.startsWith('/profile/design/')) return { data: design };
  if (path === '/feed/user/u1/pinned') return { item: pinned };
  if (path === '/feed/mtn') return { data: { items: [post('p1'), post('p2')], nextCursor: null } };
  return {};
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls.length = 0;
  descriptors.length = 0;
  profile = user;
  pinned = null;
  design = { oxyUserId: 'u1', postsCount: 2 };
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const body = JSON.stringify(answer(String(input instanceof Request ? input.url : input)));
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});

type Props = Parameters<typeof ProfileScreen>[0];

async function draw(props: Partial<Props> = {}) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <GestureHandlerRootView>
        {toElement(
          ProfileScreen({
            username: '@nate',
            row: (p: { id: string }) => <Text testID={`row-${p.id}`}>{p.id}</Text>,
            ...props,
          } as Props),
        )}
      </GestureHandlerRootView>,
    );
  });
  // The account, its design, then the tab's first page: each a fetch and a draw.
  for (let i = 0; i < 20; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  return tree;
}

const texts = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root
    .findAll((n) => typeof n.props.children === 'string')
    .map((n) => n.props.children as string);

it('reads the account and draws its summary, strip and posts on the web', async () => {
  const tree = await draw();
  // The publisher's lanes (their tabs) are read after the tab's first page.
  expect(calls).toEqual([
    '/profile/by-handle',
    '/profile/design/u1',
    '/feed/user/u1/pinned',
    '/feed/mtn',
    '/lanes',
  ]);
  expect(texts(tree)).toEqual(expect.arrayContaining(['Nate', 'Followers', 'Joined', '2020']));
  expect(tree.root.findAllByProps({ testID: 'row-p1' }).length).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({ testID: 'row-p2' }).length).toBeGreaterThan(0);
});

it("draws the host's controls on another's profile, with the account they act on", async () => {
  const controls = jest.fn((u: { id: string }) => <Text testID="controls">{u.id}</Text>);
  const below = jest.fn((u: { id: string }) => <Text testID="below">{u.id}</Text>);
  const tree = await draw({
    viewerId: 'someone-else',
    controls,
    belowSummary: below,
  } as Partial<Props>);
  expect(tree.root.findAllByProps({ testID: 'controls' }).length).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({ testID: 'below' }).length).toBeGreaterThan(0);
  expect(controls.mock.calls.at(-1)?.[0].id).toBe('u1');
  expect(texts(tree)).not.toContain('Edit Profile');
});

it("draws the owner's actions, not the host's controls, on the reader's own profile", async () => {
  const controls = jest.fn(() => <Text testID="controls">c</Text>);
  const tree = await draw({ viewerId: 'u1', viewerUsername: 'nate', controls } as Partial<Props>);
  expect(tree.root.findAllByProps({ testID: 'controls' })).toHaveLength(0);
  expect(tree.root.findAllByProps({ testID: 'profile-owner-actions' }).length).toBeGreaterThan(0);
});

it('says what the account is under its handle: category, community, move, origin, privacy', async () => {
  profile = { ...user, kind: 'community', accountCategories: ['news', 'sports'] };
  design = {
    oxyUserId: 'u1',
    privacy: { profileVisibility: 'followers_only' },
    remote: { memorial: true, locked: true, movedTo: { handle: 'ana@x.social', actorUri: 'a' } },
  };
  const onLink = jest.fn();
  const tree = await draw({
    categoryLabel: (id: string) => (id === 'news' ? 'News' : undefined),
    onPlace: onLink,
    communityPanel: (u: { id: string }) => <Text testID="panel">{u.id}</Text>,
  } as Partial<Props>);
  expect(tree.root.findAllByProps({ testID: 'panel' }).length).toBeGreaterThan(0);
  expect(texts(tree)).toEqual(
    expect.arrayContaining([
      'News',
      'Community',
      'This account has moved to @ana@x.social',
      'In memoriam',
      'Approves followers',
      'Followers only',
    ]),
  );
  expect(texts(tree)).not.toContain('Sports');
  // Followers only hides the posts as a private profile does.
  expect(calls).not.toContain('/feed/mtn');
});

it("heads the posts tab with the pinned post, through the host's pinned row", async () => {
  pinned = post('pin');
  const tree = await draw({
    pinnedRow: (p: { id: string }) => <Text testID={`pinned-${p.id}`}>{p.id}</Text>,
  } as Partial<Props>);
  expect(tree.root.findAllByProps({ testID: 'pinned-pin' }).length).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({ testID: 'row-p1' }).length).toBeGreaterThan(0);
});

it("keeps a private profile's posts from another reader, and shows them to its owner", async () => {
  design = { oxyUserId: 'u1', privacy: { profileVisibility: 'private' } };
  const other = await draw({ viewerId: 'someone-else' } as Partial<Props>);
  expect(texts(other)).toEqual(
    expect.arrayContaining(['This profile is private', 'Follow this account to see their posts']),
  );
  expect(calls).not.toContain('/feed/mtn');
  calls.length = 0;
  const own = await draw({ viewerId: 'u1', viewerUsername: 'nate' } as Partial<Props>);
  expect(calls).toContain('/feed/mtn');
  expect(own.root.findAllByProps({ testID: 'row-p1' }).length).toBeGreaterThan(0);
});

it("draws a tab the host names with the host's view", async () => {
  const tree = await draw({
    tab: 'jobs',
    hostTabs: ['jobs'],
    tabView: (key: string, u: { id: string }) => <Text testID={`host-${key}`}>{u.id}</Text>,
  } as Partial<Props>);
  expect(tree.root.findAllByProps({ testID: 'host-jobs' }).length).toBeGreaterThan(0);
  expect(texts(tree)).not.toContain('Coming soon');
});

it("reads a lane's own feed on its posts tab, with no pinned post", async () => {
  pinned = post('pin');
  const tree = await draw({ laneId: 'L1' } as Partial<Props>);
  expect(descriptors).toEqual(['lane|L1']);
  expect(calls).not.toContain('/feed/user/u1/pinned');
  expect(tree.root.findAllByProps({ testID: 'row-p1' }).length).toBeGreaterThan(0);
});

it("draws the host's gate in place of a collection tab's cards, and reads none", async () => {
  const tree = await draw({
    tab: 'feeds',
    collectionGate: <Text testID="gate">gated</Text>,
  } as Partial<Props>);
  expect(tree.root.findAllByProps({ testID: 'gate' }).length).toBeGreaterThan(0);
  expect(calls.some((c) => c.startsWith('/feeds') || c.startsWith('/lists'))).toBe(false);
});

it("gives the host's head the account, its design and the tab once read", async () => {
  const seo = jest.fn(() => null);
  await draw({ tab: 'media', seo } as Partial<Props>);
  const [account, read, tab] = seo.mock.calls.at(-1) as unknown as [
    { id: string },
    { oxyUserId: string },
    string,
  ];
  expect(account.id).toBe('u1');
  expect(read.oxyUserId).toBe('u1');
  expect(tab).toBe('media');
});

it("gives the host's head no account for a profile that could not be shown", async () => {
  profile = null as unknown as Record<string, unknown>;
  const seo = jest.fn(() => null);
  const tree = await draw({ seo } as Partial<Props>);
  expect(texts(tree)).toContain('Profile not found');
  expect(seo).toHaveBeenCalled();
  expect((seo.mock.calls.at(-1) as unknown[])[0] ?? null).toBeNull();
});

it("opens another tab as the host's route, and jumps to the strip for the tab shown", async () => {
  const onSelectTab = jest.fn();
  const tree = await draw({ onSelectTab } as Partial<Props>);
  const strip = tree.root.find(
    (n) => typeof n.props.onValueChange === 'function' && n.props.value === 'posts',
  );
  calls.length = 0;
  await act(async () => {
    strip.props.onValueChange('posts');
  });
  // The tab shown, pressed again: no route, no read, its posts kept.
  expect(onSelectTab).not.toHaveBeenCalled();
  expect(calls).toEqual([]);
  expect(tree.root.findAllByProps({ testID: 'row-p1' }).length).toBeGreaterThan(0);
  await act(async () => {
    strip.props.onValueChange('replies');
  });
  expect(onSelectTab).toHaveBeenCalledWith('replies');
});

it('reads the account, the pinned post and the first page again on a pull, the page kept', async () => {
  pinned = post('pin');
  const tree = await draw({
    pinnedRow: (p: { id: string }) => <Text testID={`pinned-${p.id}`}>{p.id}</Text>,
  } as Partial<Props>);
  const list = tree.root.find((n) => typeof n.props.onRefresh === 'function');
  calls.length = 0;
  pinned = post('pin2');
  await act(async () => {
    list.props.onRefresh();
  });
  for (let i = 0; i < 10; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  expect(calls).toEqual([
    '/profile/by-handle',
    '/profile/design/u1',
    '/feed/user/u1/pinned',
    '/feed/mtn',
    // The lanes' tabs, after the tab's first page.
    '/lanes',
  ]);
  expect(tree.root.findAllByProps({ testID: 'pinned-pin2' }).length).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({ testID: 'row-p1' }).length).toBeGreaterThan(0);
});
