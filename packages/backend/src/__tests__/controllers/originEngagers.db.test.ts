/**
 * `GET /posts/:id/likes/origin` and `.../reposts/origin`, through the real
 * handlers over real rows: the list Mention holds and the origin's list add up to
 * one list with nobody twice, under the viewer's blocks and the instance policy,
 * and showing it writes nothing and resolves nobody in Oxy.
 *
 * The network is mocked at its boundaries (the AppView, Oxy's identity lookup,
 * user summaries), and so is the claim, which is a Redis script.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Page cursors are signed with a subkey of this root.
vi.hoisted(() => {
  process.env.MENTION_PRIVATE_KEY = 'test-federation-private-key';
});

const state = vi.hoisted(() => ({
  claim: vi.fn(),
  xrpcGet: vi.fn(),
  lookup: vi.fn(),
  resolveIdentity: vi.fn(),
  summaries: vi.fn(),
  check: vi.fn(),
  blocked: [] as string[],
  stores: new Map<string, Map<string, unknown>>(),
}));

vi.mock('../../runtime/socketServer', () => ({ getRuntimeSocketServer: () => undefined }));
vi.mock('../../utils/oxyHelpers', () => ({
  createScopedOxyClient: () => ({
    privacy: { blocked: async () => state.blocked.map(blockedRow), restricted: async () => [] },
    follows: { viewerGraph: async () => ({ followingIds: [], mutualIds: [], blockedIds: [] }) },
  }),
  getServiceOxyClient: () => ({
    users: { get: vi.fn(), getMany: vi.fn(async () => []), lookupMany: vi.fn() },
  }),
}));
vi.mock('../../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn(async (posts: object[]) => posts) },
  resolveUserSummaries: state.summaries,
  degradedActorSummary: (id: string) => ({ id, username: '', name: {} }),
}));
vi.mock('../../connectors/oxyIdentity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/oxyIdentity')>()),
  lookupOxyIdentities: state.lookup,
  resolveOxyIdentity: state.resolveIdentity,
}));
vi.mock('../../connectors/atproto/xrpcClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/atproto/xrpcClient')>()),
  xrpcGet: state.xrpcGet,
}));
vi.mock('../../connectors/originEngagement/limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/originEngagement/limits')>()),
  claimOriginReads: state.claim,
}));
vi.mock('../../connectors/originEngagement/postCheck', () => ({ checkOriginPost: state.check }));
vi.mock('../../utils/cache', async () => {
  const { createMemoryCache } = await import('../helpers/memoryCache');
  return {
    createCache: ({ name }: { name: string }) => {
      const store = new Map<string, unknown>();
      state.stores.set(name, store);
      return createMemoryCache(store);
    },
  };
});

function blockedRow(userId: string) {
  return { blockedId: userId };
}

import { type PostOriginPerson, PostType } from '@mention/shared-types';
import { count, eq, inArray } from 'drizzle-orm';
import { config } from '../../config';
import { getBlockedDomainPolicy } from '../../connectors/activitypub/federationBlockPolicy';
import { resetOriginPeople } from '../../connectors/originEngagement/people';
import {
  getPostLikes,
  getPostOriginLikers,
  getPostOriginReposters,
  getPostReposts,
} from '../../controllers/posts/engagementLists';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { likes } from '../../db/schema/engagement';
import { posts } from '../../db/schema/posts';
import { userSettings } from '../../db/schema/userProfile';
import { clearServiceScope, seedPost, serviceScope } from '../helpers/serviceFixtures';

const scope = serviceScope('origin-engagers');
const VIEWER = scope.user('viewer');
const AUTHOR = scope.user('author');
const BLOCKED_DOMAIN = getBlockedDomainPolicy()[0].domain;
const switches = { ...config.federation };

const did = (letter: string) => `did:plc:${letter.repeat(24)}`;
const actor = (letter: string, handle = `${letter}.bsky.social`) => ({
  did: did(letter),
  handle,
  displayName: `Person ${letter}`,
  avatar: `https://cdn.bsky.app/img/avatar/plain/${did(letter)}/cid`,
});

/** Who Oxy already holds, by DID; everybody else it has never seen. */
let oxyAccounts: Map<string, { userId: string; redirectedUserIds?: string[] }>;
let postId: string;

async function seedImported(overrides: Parameters<typeof seedPost>[1] = {}) {
  const rkey = `${Date.now()}${Math.floor(Math.random() * 100_000)}`;
  const post = await seedPost(scope, {
    oxyUserId: AUTHOR,
    federation: {
      activityId: `at://${did('z')}/app.bsky.feed.post/${rkey}`,
      actorUri: did('z'),
    },
    ...overrides,
  });
  return post.id;
}

/** The union of what the list handlers answer, as these tests read it. */
interface Body {
  status?: string;
  people: PostOriginPerson[];
  users: Array<{ id: string }>;
  nextCursor?: string;
  origin?: boolean;
}

async function call(
  handler: typeof getPostOriginLikers,
  { id = postId, query = {} }: { id?: string; query?: Record<string, string> } = {},
) {
  const captured: { status: number; body: Body } = { status: 200, body: { people: [], users: [] } };
  const res = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: unknown) {
      captured.body = body as Body;
      return this;
    },
  };
  await handler(
    { params: { id }, query, headers: {}, user: { id: VIEWER }, accessToken: 't' } as never,
    res as never,
  );
  return captured;
}

async function rowCounts() {
  const [[likeRows], [postRows]] = await Promise.all([
    getDb().select({ total: count() }).from(likes).where(eq(likes.postId, postId)),
    getDb().select({ total: count() }).from(posts).where(eq(posts.repostOf, postId)),
  ]);
  return [likeRows.total, postRows.total];
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  config.federation.originPeople = 'enforce';
  resetOriginPeople();
  for (const store of state.stores.values()) store.clear();
  state.blocked = [];
  oxyAccounts = new Map();
  for (const mock of [state.claim, state.xrpcGet, state.lookup, state.summaries, state.check]) {
    mock.mockReset();
  }
  state.resolveIdentity.mockReset();
  state.claim.mockResolvedValue({ status: 'ok', claimed: [0], claimedAt: 1 });
  state.lookup.mockImplementation(async (identifiers: string[]) =>
    identifiers.map((identifier) => ({
      identifier,
      userId: oxyAccounts.get(identifier)?.userId ?? null,
      redirectedUserIds: oxyAccounts.get(identifier)?.redirectedUserIds ?? [],
      externalIdentities: [],
    })),
  );
  state.summaries.mockImplementation(
    async (ids: string[]) =>
      new Map(
        ids.map((id) => [
          id,
          { user: { id, username: `${id}@bsky.social`, name: {}, isFederated: true } },
        ]),
      ),
  );
  await clearServiceScope(scope);
  postId = await seedImported();
});

afterEach(async () => {
  Object.assign(config.federation, switches);
  await getDb()
    .delete(userSettings)
    .where(inArray(userSettings.oxyUserId, [AUTHOR]));
  await clearServiceScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('the switch', () => {
  it('off changes nothing: no hint, nothing to add, nothing spent', async () => {
    config.federation.originPeople = 'off';

    expect((await call(getPostLikes)).body).not.toHaveProperty('origin');
    expect((await call(getPostReposts)).body).not.toHaveProperty('origin');
    expect((await call(getPostOriginLikers)).body).toEqual({ status: 'none', people: [] });
    expect(state.claim).not.toHaveBeenCalled();
    expect(state.xrpcGet).not.toHaveBeenCalled();
    expect(state.check).not.toHaveBeenCalled();
  });

  it('shadow measures the first page of a list and shows nothing', async () => {
    config.federation.originPeople = 'shadow';

    const local = await call(getPostLikes);
    await vi.waitFor(() => expect(state.claim).toHaveBeenCalledTimes(1));

    expect(local.body).not.toHaveProperty('origin');
    expect((await call(getPostOriginLikers)).body).toEqual({ status: 'none', people: [] });
    await call(getPostLikes, { query: { cursor: 'later-page' } });
    expect(state.claim).toHaveBeenCalledTimes(1);
    expect(state.xrpcGet).not.toHaveBeenCalled();
  });

  it('enforce marks the lists of an imported post, and of no other', async () => {
    const native = (await seedPost(scope, { oxyUserId: AUTHOR })).id;

    expect((await call(getPostLikes)).body.origin).toBe(true);
    expect((await call(getPostReposts)).body.origin).toBe(true);
    expect((await call(getPostLikes, { id: native })).body).not.toHaveProperty('origin');
    expect((await call(getPostOriginLikers, { id: native })).body).toEqual({
      status: 'none',
      people: [],
    });
    expect(state.xrpcGet).not.toHaveBeenCalled();
  });
});

describe("the origin's likers", () => {
  it('follow the local list with nobody twice, under every exclusion, and write nothing', async () => {
    const liker = scope.user('already-liker');
    const merged = scope.user('merged-liker');
    const known = scope.user('known');
    const blocked = scope.user('blocked');
    const downvoter = scope.user('downvoter');
    await getDb()
      .insert(likes)
      .values([
        { userId: liker, postId, value: 1 },
        { userId: merged, postId, value: 1 },
        { userId: downvoter, postId, value: -1 },
      ]);
    state.blocked = [blocked];
    oxyAccounts = new Map([
      [did('a'), { userId: liker }],
      // Merged into another account since it liked the post here.
      [did('b'), { userId: scope.user('survivor'), redirectedUserIds: [merged] }],
      [did('c'), { userId: known }],
      [did('d'), { userId: blocked }],
      [did('e'), { userId: downvoter }],
      // The same person through a second account on the network.
      [did('f'), { userId: known }],
    ]);
    state.xrpcGet.mockResolvedValue({
      likes: [
        ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((letter) => ({ actor: actor(letter) })),
        // A blocked instance and our own people, seen through the bridge.
        { actor: actor('h', `user.${BLOCKED_DOMAIN}.ap.brid.gy`) },
        { actor: actor('i', `user.${config.federation.domain}.ap.brid.gy`) },
        { actor: actor('j', BLOCKED_DOMAIN) },
      ],
      cursor: 'page-two',
    });
    const before = await rowCounts();

    const local = await call(getPostLikes);
    const origin = await call(getPostOriginLikers);

    expect(local.body.users.map((user) => user.id).sort()).toEqual([liker, merged].sort());
    expect(origin.body.status).toBe('ok');
    expect(origin.body.people.map((p) => p.key)).toEqual([did('c'), did('e'), did('g')]);
    const [first, , unknown] = origin.body.people;
    expect(first.user).toMatchObject({ id: known });
    expect(first.avatar).toBeUndefined();
    expect(unknown.user).toBeUndefined();
    expect(unknown).toMatchObject({
      handle: 'g@bsky.social',
      resolve: did('g'),
      displayName: 'Person g',
    });
    expect(unknown.avatar).toContain('/media/proxy?url=');
    expect(unknown.avatar).toContain('&cache=none');
    expect(origin.body.nextCursor).toEqual(expect.any(String));
    // Somebody was withheld, which an empty list would have to say.
    expect(origin.body.partial).toBe(true);
    expect(state.lookup).toHaveBeenCalledTimes(1);
    expect(state.resolveIdentity).not.toHaveBeenCalled();
    expect(await rowCounts()).toEqual(before);
    expect(state.check).toHaveBeenCalledTimes(1);
  });

  it('pass the cursor on, and check the post on the first page only', async () => {
    state.xrpcGet.mockResolvedValue({ likes: [{ actor: actor('a') }], cursor: 'page-two' });
    const first = await call(getPostOriginLikers);
    await call(getPostOriginLikers, { query: { cursor: first.body.nextCursor } });

    expect(state.xrpcGet.mock.calls[1][2]).toMatchObject({ cursor: 'page-two' });
    expect(state.check).toHaveBeenCalledTimes(1);
    expect((await call(getPostOriginLikers, { query: { cursor: 'junk' } })).status).toBe(400);
  });

  it('say whether somebody listed is withheld, and not for those listed above', async () => {
    const here = scope.user('here');
    await getDb().insert(likes).values({ userId: here, postId, value: 1 });
    oxyAccounts = new Map([[did('a'), { userId: here }]]);
    state.xrpcGet.mockResolvedValue({ likes: [{ actor: actor('a') }] });

    expect((await call(getPostOriginLikers)).body).toEqual({ status: 'ok', people: [] });
  });

  it('are asked and counted for the person reading', async () => {
    state.xrpcGet.mockResolvedValue({ likes: [] });
    await call(getPostOriginLikers);
    expect(state.claim).toHaveBeenCalledWith(expect.objectContaining({ person: VIEWER }));
    expect(state.check).toHaveBeenCalledWith(expect.anything(), expect.anything(), VIEWER);
  });

  it('share one read between viewers and still apply each one’s blocks', async () => {
    const other = scope.user('other');
    oxyAccounts = new Map([[did('a'), { userId: other }]]);
    state.xrpcGet.mockResolvedValue({ likes: [{ actor: actor('a') }] });

    expect((await call(getPostOriginLikers)).body.people).toHaveLength(1);
    state.blocked = [other];
    // The viewer's own cached block list expires; the shared page does not.
    for (const [name, store] of state.stores) if (name !== 'OriginPeoplePages') store.clear();
    expect((await call(getPostOriginLikers)).body.people).toHaveLength(0);
    expect(state.xrpcGet).toHaveBeenCalledTimes(1);
  });

  it('are not shown when who they are cannot be checked', async () => {
    state.xrpcGet.mockResolvedValue({ likes: [{ actor: actor('a') }] });
    state.lookup.mockRejectedValue(new Error('oxy down'));

    expect((await call(getPostOriginLikers)).body).toEqual({ status: 'unavailable', people: [] });
  });
});

describe('a person Oxy holds under their handle only', () => {
  it('is still under the viewer’s block', async () => {
    const blocked = scope.user('blocked');
    oxyAccounts = new Map([['a@bsky.social', { userId: blocked }]]);
    state.blocked = [blocked];
    state.xrpcGet.mockResolvedValue({ likes: [{ actor: actor('a') }, { actor: actor('b') }] });

    const origin = await call(getPostOriginLikers);

    expect(origin.body.people.map((p) => p.key)).toEqual([did('b')]);
  });
});

describe("the origin's reposters", () => {
  it('leave out whoever reposted it here', async () => {
    const reposter = scope.user('reposter');
    await seedPost(scope, {
      oxyUserId: reposter,
      type: PostType.REPOST,
      content: {},
      boostOf: postId,
    });
    oxyAccounts = new Map([[did('a'), { userId: reposter }]]);
    state.xrpcGet.mockResolvedValue({ repostedBy: [actor('a'), actor('b')] });

    const origin = await call(getPostOriginReposters);

    expect(origin.body.people.map((p) => p.key)).toEqual([did('b')]);
  });
});

describe('what hides the lists', () => {
  it('an author who hides like counts hides who liked, not who reposted', async () => {
    await getDb().insert(userSettings).values({ oxyUserId: AUTHOR, privacyHideLikeCounts: true });

    expect((await call(getPostLikes)).body).not.toHaveProperty('origin');
    expect((await call(getPostReposts)).body.origin).toBe(true);
    expect((await call(getPostOriginLikers)).body).toEqual({ status: 'none', people: [] });
    expect(state.xrpcGet).not.toHaveBeenCalled();
  });

  it('a post that hides its counts has neither', async () => {
    const hidden = await seedImported({ metadata: { hideEngagementCounts: true } });

    expect((await call(getPostLikes, { id: hidden })).body).not.toHaveProperty('origin');
    expect((await call(getPostReposts, { id: hidden })).body).not.toHaveProperty('origin');
  });

  it('a post the viewer may not see is not found, and nothing is asked', async () => {
    state.blocked = [AUTHOR];

    expect((await call(getPostOriginLikers)).status).toBe(404);
    expect(state.xrpcGet).not.toHaveBeenCalled();
  });
});

describe('a network that publishes no list', () => {
  it('says so for X likes without asking anybody', async () => {
    const tweet = await seedImported({
      federation: {
        activityId: `https://bird.makeup/users/nasa/statuses/${Date.now()}`,
        actorUri: 'https://bird.makeup/users/nasa',
      },
    });

    expect((await call(getPostOriginLikers, { id: tweet })).body).toEqual({
      status: 'not-exposed',
      people: [],
    });
    expect(state.claim).not.toHaveBeenCalled();
  });
});
