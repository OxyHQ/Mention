import 'react-native-gesture-handler/jestSetup';
import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { toElement } from '@oxy.so/bloom-language';
import { ProfileScreen } from '@/Sources/MentionProfile/ProfileScreen.bloom';

// The posts tab leads with the profile's pinned post (`GET /feed/user/:id/pinned`), as
// ProfileTabs.tsx does with `listLeadingComponent` and `leadingPostId`: first, marked pinned, and
// the feed's own copy left out. A lane's tab and the other tabs read no pinned post.

const user = {
  id: 'u1',
  username: 'oxy',
  name: { displayName: 'Oxy' },
  kind: 'personal',
  createdAt: '2020-03-01T00:00:00.000Z',
  _count: { followers: 12, following: 3 },
};
const author = { id: 'u1', username: 'oxy', name: { displayName: 'Oxy' }, kind: 'personal' };
const post = (id: string, isPinned = false) => ({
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
    isPinned,
    isEdited: false,
    isSensitive: false,
    isThread: false,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    status: 'published',
  },
});

let pinned: unknown = { item: post('pin', true) };
const paths: string[] = [];

const mounted: TestRenderer.ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  paths.length = 0;
  pinned = { item: post('pin', true) };
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    paths.push(url.pathname);
    let body: unknown = {};
    if (url.pathname === '/profile/by-handle') body = { profile: user };
    else if (url.pathname === '/feed/user/u1/pinned') body = pinned;
    else if (url.pathname === '/feed/mtn')
      // The author feed carries the pinned post too; the tab shows it once, first.
      body = { data: { items: [post('p1'), post('pin', true), post('p2')], nextCursor: null } };
    else if (url.pathname === '/lanes') body = { data: [{ id: 'L1', name: 'Changelog' }] };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
});

async function settle() {
  for (let i = 0; i < 20; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
}

type Props = Parameters<typeof ProfileScreen>[0];
type Row = { id: string; metadata: { isPinned?: boolean } };

async function draw(props: Partial<Props> = {}) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <GestureHandlerRootView>
        {toElement(
          ProfileScreen({
            username: '@oxy',
            row: (p: Row) => (
              <Text testID={`row-${p.id}`}>{p.metadata.isPinned ? 'Pinned' : p.id}</Text>
            ),
            ...props,
          } as Props),
        )}
      </GestureHandlerRootView>,
    );
  });
  mounted.push(tree);
  await settle();
  return tree;
}

/** The post rows' ids, in the list's order. */
const rows = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root
    .findAll(
      (n) =>
        typeof n.type === 'string' &&
        typeof n.props.testID === 'string' &&
        n.props.testID.startsWith('row-'),
    )
    .map((n) => (n.props.testID as string).slice(4));

describe("ProfileScreen.bloom's pinned post", () => {
  it('leads the posts tab with the pinned post, once, marked pinned', async () => {
    const tree = await draw();
    expect(paths).toContain('/feed/user/u1/pinned');
    expect(rows(tree)).toEqual(['pin', 'p1', 'p2']);
    expect(tree.root.findAllByProps({ children: 'Pinned' }).length).toBeGreaterThan(0);
  });

  it('draws the feed alone when the profile pins nothing', async () => {
    pinned = { item: null };
    const tree = await draw();
    expect(rows(tree)).toEqual(['p1', 'pin', 'p2']);
  });

  it("reads no pinned post on a lane's tab or another tab", async () => {
    await draw({ laneId: 'L1' } as Partial<Props>);
    expect(paths).not.toContain('/feed/user/u1/pinned');
    act(() => {
      for (const t of mounted.splice(0)) t.unmount();
    });
    paths.length = 0;
    await draw({ tab: 'replies' } as Partial<Props>);
    expect(paths).not.toContain('/feed/user/u1/pinned');
  });
});
