import { adultSafetyFixture } from '../helpers/adultSafety';
import { lookupManyOf } from '../helpers/oxyLookup';
// Hydration reads the shown community notes for every post it renders. That is
// CrowdSource behind the real workload transport, whose first act is a POST to
// Oxy's workload challenge — a network round trip no budget here is about.
vi.mock('../../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ communityNotes: { shown: async () => [] } }),
}));
/**
 * `GET /posts/:id` must resolve the viewer's block/restrict list and follow
 * graph exactly ONCE per request.
 *
 * `getPostById` resolves all four (`resolveViewerPrivacyAndGraph`) and threads
 * the result into `hydratePosts` as `viewerPrivacy`/`viewerGraph`. If a future
 * change stops threading either one, `buildViewerContext`
 * falls back to fetching it AGAIN, on the SAME `oxyClient` instance — so the
 * regression this guards against shows up as a call count of 2, not 1.
 *
 * The four are spied on the OXY CLIENT itself, not on `utils/privacyHelpers`:
 * `resolveViewerPrivacyAndGraph` and `buildViewerContext`'s fallback both call
 * `getBlockedUserIds`/`getRestrictedUserIds` internally, as same-module
 * references — mocking the module would spy on the export table, which
 * neither of those internal calls goes through. The client passed in IS under
 * this test's control, so it is where the real double-fetch would show.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CachedUserSummary } from '../../services/accounts/userSummaryCache';

const { getUsersByIds, cacheStore, importRemoteEngagementOnView } = vi.hoisted(() => ({
  getUsersByIds: vi.fn(),
  cacheStore: new Map<string, CachedUserSummary>(),
  importRemoteEngagementOnView: vi.fn(),
}));

vi.mock('../../connectors/remoteEngagementImport', () => ({ importRemoteEngagementOnView }));

const oxyClient = {
  privacy: {
    blocked: vi.fn(async () => []),
    restricted: vi.fn(async () => []),
  },
  follows: {
    following: vi.fn(async () => ({ following: [] })),
    followers: vi.fn(async () => ({ followers: [] })),
    viewerGraph: vi.fn(async () => ({})),
  },
};

vi.mock('../../utils/oxyHelpers', () => ({
  createScopedOxyClient: () => oxyClient,
  callerOxyUser: () => undefined,
  callerAccountAccess: () => undefined,
  getServiceOxyClient: () => ({
    safety: adultSafetyFixture(),
    // Hydration resolves authors through `lookupMany`, answered by the same
    // double. Without it every author fell to the per-id `users.get` fallback on
    // the REAL runtime client: an HTTP request to Oxy per author.
    users: { getMany: getUsersByIds, lookupMany: lookupManyOf(getUsersByIds) },
    getClarityDocuments: vi.fn(async () => ({})),
    assets: { publicUrl: (id: string) => `https://cdn.test/${id}` },
  }),
}));

vi.mock('../../services/accounts/userSummaryCache', () => ({
  mget: vi.fn(async (ids: string[]) => {
    const hits = new Map<string, CachedUserSummary>();
    for (const id of ids) {
      const hit = cacheStore.get(id);
      if (hit) hits.set(id, hit);
    }
    return hits;
  }),
  mset: vi.fn(async (entries: Map<string, CachedUserSummary>) => {
    for (const [id, value] of entries) cacheStore.set(id, value);
  }),
}));

import { closePostgres, connectPostgres } from '../../db/postgres';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';
import { getPostById } from '../../controllers/posts/readPosts';

const scope = postScope('post-detail-oxy-call-budget');
const VIEWER = scope.user('viewer');

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(() => {
  cacheStore.clear();
  getUsersByIds.mockReset();
  getUsersByIds.mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({ id, username: id, name: { displayName: id }, badges: [], verified: false })),
  );
  oxyClient.privacy.blocked.mockClear();
  oxyClient.privacy.restricted.mockClear();
  oxyClient.follows.following.mockClear();
  oxyClient.follows.followers.mockClear();
  importRemoteEngagementOnView.mockClear();
});

afterEach(async () => {
  await clearPostScope(scope);
});

function makeReq(postId: string) {
  return {
    accessToken: 'test-viewer-session',
    user: { id: VIEWER },
    params: { id: postId },
    query: {},
  } as never;
}

function makeRes() {
  return {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
}

describe('GET /posts/:id — viewer privacy/graph call budget', () => {
  it('fetches blocked/restricted/following/followers exactly once each', async () => {
    const post = await seedPost(scope);
    const res = makeRes();

    await getPostById(makeReq(post.id) as never, res as never);

    expect(res.statusCode).toBe(200);
    expect((res.body as { id?: string } | undefined)?.id).toBe(post.id);
    expect(oxyClient.privacy.blocked).toHaveBeenCalledTimes(1);
    expect(oxyClient.privacy.restricted).toHaveBeenCalledTimes(1);
    expect(oxyClient.follows.following).toHaveBeenCalledTimes(1);
    expect(oxyClient.follows.followers).toHaveBeenCalledTimes(1);
  });
});

describe("GET /posts/:id — a crawler's view", () => {
  const signedOut = (postId: string, userAgent: string) =>
    ({ headers: { 'user-agent': userAgent }, params: { id: postId }, query: {} }) as never;

  it('serves the post and imports no remote engagement', async () => {
    const post = await seedPost(scope);
    const res = makeRes();

    await getPostById(
      signedOut(post.id, 'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)'),
      res as never,
    );

    expect(res.statusCode).toBe(200);
    expect((res.body as { id?: string } | undefined)?.id).toBe(post.id);
    expect(importRemoteEngagementOnView).not.toHaveBeenCalled();
  });

  it("still imports for a signed-out person's view", async () => {
    const post = await seedPost(scope);
    const res = makeRes();

    await getPostById(
      signedOut(post.id, 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'),
      res as never,
    );

    expect(res.statusCode).toBe(200);
    expect(importRemoteEngagementOnView).toHaveBeenCalledOnce();
  });
});
