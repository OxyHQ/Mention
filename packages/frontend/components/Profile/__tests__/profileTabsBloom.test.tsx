import 'react-native-gesture-handler/jestSetup';
import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { toElement } from '@oxy.so/bloom-language';
import { ProfileCard } from '@/Sources/MentionCards/ProfileCard.bloom';
import { ConnectionsScreen } from '@/Sources/MentionProfile/ConnectionsScreen.bloom';
import {
  mediaVideoExtension,
  profileDuration,
  profileVideoMeta,
  profileVideoPath,
} from '@/Sources/MentionProfile/ProfileMedia.bloom';
import { ProfileScreen } from '@/Sources/MentionProfile/ProfileScreen.bloom';

// MentionProfile's grid and collection tabs drawn on the web, read with the screen's own client:
// Media and Videos (a post's own media, else its repost's or quote's; a warned post's cells
// concealed), and the Feeds, Lists and Starter Packs cards, as Android draws them.

const author = { id: 'u1', username: 'nate', name: { displayName: 'Nate' }, kind: 'personal' };
const user = {
  ...author,
  bio: 'Hello',
  createdAt: '2020-03-01T00:00:00.000Z',
  _count: { followers: 12, following: 3 },
};
type Media = Record<string, unknown>;
const metadata = (extra: Record<string, unknown> = {}) => ({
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
  ...extra,
});
// A feed item as `GET /feed/mtn` serves it, with only what the wire always carries.
const post = (
  id: string,
  media: Media[],
  { meta = {}, text = `post ${id}`, title, ...rest }: Record<string, unknown> = {},
) => ({
  id,
  user: author,
  authors: [{ ...author, role: 'owner', status: 'accepted' }],
  content: { text, ...(title ? { title } : {}), media },
  attachments: {},
  engagement: { likes: 0, downvotes: 0, reposts: 0, boosts: 0, replies: 0, saves: 0, views: 1200 },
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
  metadata: metadata(meta as Record<string, unknown>),
  ...rest,
});
// A repost's or quote's post: the same shape, quoted text.
const summary = (id: string, media: Media[], meta: Record<string, unknown> = {}) =>
  post(id, media, { meta, text: `quoted ${id}` });
const image = (id: string, extra: Media = {}) => ({
  id,
  type: 'image',
  url: `https://cdn.test/${id}.jpg`,
  ...extra,
});
const video = (id: string, extra: Media = {}) => ({
  id,
  type: 'video',
  url: `https://cdn.test/${id}.mp4`,
  thumbUrl: `https://cdn.test/${id}-thumb.jpg`,
  ...extra,
});

const gridPosts = [
  post('p1', [image('a'), image('a'), image('b', { thumbUrl: 'https://cdn.test/b-t.jpg' })]),
  post('p2', [video('v1', { durationSec: 3725, width: 1920, height: 1080 })], {
    title: 'A long one',
  }),
  post('p3', [video('v2', { aspectRatio: 0.5625 })], { meta: { isSensitive: true } }),
  post('p4', [video('v3', { orientation: 'landscape' })], { meta: { spoilerText: 'Spoilers' } }),
  post('p5', [{ id: '', type: 'image', url: 'https://cdn.test/clip.MOV' }], { text: '' }),
  post('p6', [], { quotedPost: summary('q1', [image('qa')], { isSensitive: true }) }),
  post('p7', [], { repost: { actor: author, originalPost: summary('r1', [video('rv')]) } }),
  post('p8', []),
  post('p9', [{ id: 'nourl', type: 'image' }]),
];

const owner = { id: 'o1', username: 'ana', name: { displayName: 'Ana' }, avatar: 'a.jpg' };
const collections: Record<string, unknown> = {
  '/feeds': {
    items: [
      {
        id: 'f1',
        title: 'Rust',
        description: 'All about Rust',
        owner,
        likeCount: 4,
        keywords: ['rust', 'cargo'],
        memberAvatars: ['m1.jpg', 'm2.jpg'],
      },
      { _id: 'f2', owner: { handle: 'bob', displayName: 'Bob' }, memberOxyUserIds: ['x', 'y'] },
      { title: 'no id' },
      42,
    ],
  },
  '/feeds/generators': {
    items: [{ id: 'g1', descriptor: 'at://did:plc:x/app.bsky.feed.generator/hot', title: 'Hot' }],
  },
  '/lists': {
    items: [
      {
        id: 'l1',
        title: 'Friends',
        description: 'People I know',
        owner,
        purpose: 'curate',
        memberOxyUserIds: ['a', 'b', 'c'],
      },
      { _id: 'l2', uri: 'at://l2', createdBy: { username: 'bob' }, purpose: 'mod' },
      { _id: 'l3', creator: { handle: 'cy' } },
      {},
    ],
  },
  '/starter-packs': {
    items: [
      {
        id: 's1',
        name: 'Rustaceans',
        description: 'Start here',
        creator: owner,
        memberOxyUserIds: ['a', 'b'],
        useCount: 7,
        memberAvatars: ['m1.jpg'],
      },
      { _id: 's2', creator: { username: 'bob' } },
      { name: 'no id' },
    ],
  },
};

let failCollections = false;
let emptyGrid = false;
const calls: string[] = [];
/** Every tree a test draws, unmounted after it: a mounted screen's tasks would outlive the run
 * (CI's in-band Jest never exited and ran out of heap with them left mounted). */
const mounted: TestRenderer.ReactTestRenderer[] = [];
function create(element: React.ReactElement) {
  const drawn = TestRenderer.create(element);
  mounted.push(drawn);
  return drawn;
}
function answer(url: string): [number, unknown] {
  const { pathname: path, searchParams } = new URL(url);
  calls.push(path);
  if (path === '/profile/by-handle') return [200, { profile: user }];
  if (path.startsWith('/profile/design/')) return [200, { data: { postsCount: 9 } }];
  if (path === '/feed/mtn') {
    const grid = /media|video/.test(searchParams.get('descriptor') ?? '');
    return [200, { data: { items: grid && !emptyGrid ? gridPosts : [], nextCursor: null } }];
  }
  if (path in collections) return failCollections ? [500, {}] : [200, collections[path]];
  return [200, {}];
}

afterEach(() => {
  act(() => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls.length = 0;
  failCollections = false;
  emptyGrid = false;
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const [status, body] = answer(String(input instanceof Request ? input.url : input));
    return new Response(JSON.stringify(body), {
      status,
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

async function draw(tab: string) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = create(
      <GestureHandlerRootView>
        {toElement(
          ProfileScreen({
            username: '@nate',
            tab,
            row: (p: { id: string }) => <Text testID={`row-${p.id}`}>{p.id}</Text>,
          } as Props),
        )}
      </GestureHandlerRootView>,
    );
  });
  await settle();
  return tree;
}

// Every image address the tree draws, wherever its view keeps it.
const uris = (tree: TestRenderer.ReactTestRenderer) => {
  const out = new Set<string>();
  for (const n of tree.root.findAll(() => true)) {
    for (const v of Object.values(n.props ?? {})) {
      const uri = typeof v === 'string' ? v : (v as { uri?: unknown } | null)?.uri;
      if (typeof uri === 'string' && uri.startsWith('https://cdn.test/')) out.add(uri);
    }
  }
  return [...out];
};

const texts = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root
    .findAll((n) => typeof n.props.children === 'string')
    .map((n) => n.props.children as string);

it('draws the media grid from the posts and the posts they embed', async () => {
  const tree = await draw('media');
  expect(calls).toContain('/feed/mtn');
  const drawn = uris(tree);
  expect(drawn).toContain('https://cdn.test/b-t.jpg');
  expect(drawn).toContain('https://cdn.test/v1-thumb.jpg');
  expect(drawn).toContain('https://cdn.test/rv-thumb.jpg');
  // The sensitive quote's cell is concealed: its picture is never drawn.
  expect(drawn).not.toContain('https://cdn.test/qa.jpg');
});

it('draws the videos tab as cards with their titles and lengths', async () => {
  const tree = await draw('videos');
  const all = texts(tree).join('|');
  expect(all).toContain('A long one');
  expect(all).toContain('1:02:05');
  expect(all).toContain('Spoilers');
});

it.each([
  ['feeds', ['Rust', 'Hot']],
  ['lists', ['Friends']],
  ['starter_packs', ['Rustaceans']],
])('draws the %s tab as cards', async (tab, titles) => {
  const tree = await draw(tab);
  const all = texts(tree).join('|');
  for (const title of titles) expect(all).toContain(title);
});

it.each([
  ['feeds', 'No feeds yet', 'Feeds published by this account will appear here.'],
  ['lists', 'No lists yet', 'Public lists created by this account will appear here.'],
  [
    'starter_packs',
    'No starter packs yet',
    'Starter packs shared by this account will appear here.',
  ],
])(
  "draws the %s tab empty when the read fails, as ProfileTabs' EmptyState",
  async (tab, title, line) => {
    failCollections = true;
    const tree = await draw(tab);
    const all = texts(tree);
    expect(all.join('|')).not.toContain('Rust');
    expect(all).toContain(title);
    expect(all).toContain(line);
  },
);

it.each([
  ['videos', 'No videos yet', 'Videos shared by this account will appear here.'],
  ['media', 'No media posts yet', 'Photos and videos you share will appear here.'],
])("draws an empty %s tab as its grid's EmptyState, title and line", async (tab, title, line) => {
  emptyGrid = true;
  const tree = await draw(tab);
  const all = texts(tree);
  expect(all).toContain(title);
  expect(all).toContain(line);
});

it('formats a video card', () => {
  const v = {
    postId: 'p',
    index: 1,
    concealed: false,
    createdAt: '2024-01-01T00:00:00.000Z',
    landscape: true,
  };
  expect(profileVideoPath(v)).toBe('/watch/p?mediaIndex=1');
  expect(profileVideoPath({ ...v, landscape: false })).toBe('/videos?postId=p&mediaIndex=1');
  expect(profileDuration(65)).toBe('1:05');
  expect(profileDuration(3605)).toBe('1:00:05');
  expect(profileVideoMeta({ ...v, views: 1 })).toContain('1 view');
  expect(profileVideoMeta({ ...v, createdAt: 'not a date' })).toBe('');
  expect(mediaVideoExtension('clip.WEBM')).toBe(true);
  expect(mediaVideoExtension('photo.png')).toBe(false);
});

const people = [
  { id: 'c1', username: 'cy', name: { displayName: 'Cy' }, avatar: 'https://cdn.test/cy.jpg' },
  { id: 'c2', username: 'dee@mastodon.social', isFederated: true, trustScore: 80 },
  { id: 'c3', kind: 'channel', username: 'news', verified: true },
];

it.each(['followers', 'following', 'in-common', 'who-may-know'])(
  'draws the %s list',
  async (list) => {
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
      calls.push(path);
      const body = path === '/profile/by-handle' ? { profile: user } : { users: people };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = create(
        <GestureHandlerRootView>
          {toElement(ConnectionsScreen({ username: 'nate', list, onList: jest.fn() } as never))}
        </GestureHandlerRootView>,
      );
    });
    await settle();
    expect(calls[0]).toBe('/profile/by-handle');
    expect(texts(tree).length).toBeGreaterThan(0);
  },
);

it.each([
  [{ id: 'p1', username: 'ana', displayName: 'Ana', description: 'Hi there' }, {}, ['Ana', '@ana']],
  [
    { id: 'p2', username: '@bo', isFederated: true, instance: 'mastodon.social' },
    {},
    ['@bo@mastodon.social'],
  ],
  [
    { id: 'p3', handle: 'news@m.org', displayName: '  ', kind: 'channel' },
    { size: 'sm' },
    ['@news@m.org'],
  ],
  [{ id: 'p4', username: 'a/b' }, { showDivider: false }, ['Unknown user']],
])('draws a person row', async (profile, props, shown) => {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = create(
      <GestureHandlerRootView>
        {toElement(
          ProfileCard({
            profile,
            onPress: jest.fn(),
            accessory: ProfileCard({ profile: { id: 'x' } } as never),
            ...props,
          } as never),
        )}
      </GestureHandlerRootView>,
    );
  });
  const all = texts(tree);
  for (const text of shown) expect(all).toContain(text);
});
