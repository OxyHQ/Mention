import { adultSafetyFixture } from './helpers/adultSafety';
// The graph id reads go through the REQUEST's viewer-scoped client: Oxy derives
// the viewer from the credential, so the process-wide client would answer `[]`.
const getMutualUserIds = vi.fn(async () => ['oxymutual']);
const getFollowsOfFollowsIds = vi.fn(async () => ['oxyfof']);
const getFollowing = vi.fn(async () => ({ data: [] }));
vi.mock('../utils/oxyHelpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/oxyHelpers')>()),
  getServiceOxyClient: () => ({ safety: adultSafetyFixture() }),
  createScopedOxyClient: () => ({
    privacy: { blocked: vi.fn(async () => []), restricted: vi.fn(async () => []) },
    follows: {
      following: (...a: unknown[]) => getFollowing(...(a as [])),
      followers: vi.fn(async () => ({ data: [] })),
      viewerGraph: vi.fn(async () => ({ followingIds: [], mutualIds: [] })),
      mutualIds: (...a: unknown[]) => getMutualUserIds(...(a as [])),
      followsOfFollowsIds: (...a: unknown[]) => getFollowsOfFollowsIds(...(a as [])),
    },
  }),
}));
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { closePostgres, connectPostgres } from '../db/postgres';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
} from '../__tests__/helpers/federationFixtures';

const scope = federationScope('feed-controller-mutuals');

/**
 * Group E — the controller populates `ctx.mutualIds` (Oxy mutuals ∪ federated
 * mutuals) ONLY for the Mutuals feed. The engine + heavy loads are mocked; the
 * context passed to `feedEngine.run` is captured for assertions.
 */

let capturedContext: Record<string, unknown> | undefined;
const engineRun = vi.fn(async (_def: unknown, ctx: Record<string, unknown>) => {
  capturedContext = ctx;
  return { slices: [], items: [], hasMore: false, nextCursor: undefined, totalCount: 0 };
});
vi.mock('../mtn/feed/engine/FeedEngine', () => ({
  feedEngine: {
    run: (...a: unknown[]) => engineRun(...(a as [unknown, Record<string, unknown>])),
  },
}));

vi.mock('../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    follows: {
      mutualIds: vi.fn(async () => ['runtime-client-has-no-viewer']),
      followsOfFollowsIds: vi.fn(async () => ['runtime-client-has-no-viewer']),
    },
  }),
}));

vi.mock('../mtn/UserPrivacyManager', () => ({
  // A WHOLE `PrivacyState` — the controller threads the blocked/restricted sets
  // into hydration, so an exclusion-set-only mock is a value the type forbids.
  UserPrivacyManager: {
    loadPrivacyState: vi.fn(async () => ({
      blockedUserIds: new Set<string>(),
      mutedUserIds: new Set<string>(),
      restrictedUserIds: new Set<string>(),
      excludedUserIds: new Set<string>(),
    })),
  },
}));
vi.mock('../services/accounts/ListSubscriptionService', () => ({
  listSubscriptionService: { getSubscribedListMemberIds: vi.fn(async () => []) },
}));
vi.mock('../services/feed/UserPreferenceService', () => ({
  userPreferenceService: {
    getUserBehavior: vi.fn(async () => undefined),
    getTopRegion: vi.fn(() => undefined),
  },
}));

import { mtnFeedController } from '../mtn/controllers/feed.controller';

function makeRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(c: number) {
      this.statusCode = c;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
    set() {
      return this;
    },
  };
  return res;
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

const VIEWER = scope.localUserId;
const MUTUAL_ACTOR = `${scope.origin}/users/mutual`;

beforeEach(async () => {
  await clearFederationScope(scope);
  // A MUTUAL federated edge: the viewer follows the actor and is followed back.
  // Both rows are required — one direction alone must not produce a mutual.
  await seedActor(scope, { username: 'mutual', uri: MUTUAL_ACTOR, oxyUserId: 'fedmutual' });
  await seedFollow(scope, {
    remoteActorUri: MUTUAL_ACTOR,
    direction: 'outbound',
    status: 'accepted',
  });
  await seedFollow(scope, {
    remoteActorUri: MUTUAL_ACTOR,
    direction: 'inbound',
    status: 'accepted',
  });
  capturedContext = undefined;
  vi.clearAllMocks();
});

describe('MtnFeedController.getFeed → ctx.mutualIds', () => {
  it('builds mutualIds (Oxy ∪ federated) for a mutuals descriptor', async () => {
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'mutuals' },
      user: { id: VIEWER },
    } as never;
    await mtnFeedController.getFeed(req, makeRes() as never);
    expect(engineRun).toHaveBeenCalledOnce();
    const mutualIds = capturedContext?.mutualIds as string[];
    expect(mutualIds).toEqual(expect.arrayContaining(['oxymutual', 'fedmutual']));
  });

  it('builds mutualIds for a For You descriptor (socialProof active by default)', async () => {
    // Phase 5: the For You default signal set enables `socialProof`, so the
    // controller resolves mutuals to widen the network-engager set.
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'for_you' },
      user: { id: VIEWER },
    } as never;
    await mtnFeedController.getFeed(req, makeRes() as never);
    expect(getMutualUserIds).toHaveBeenCalled();
    const mutualIds = capturedContext?.mutualIds as string[];
    expect(mutualIds).toEqual(expect.arrayContaining(['oxymutual', 'fedmutual']));
  });

  it('For You still serves when the Oxy mutuals lookup fails, without a partial set', async () => {
    // Mutuals only widen For You's social proof. If the Oxy half fails the set is
    // omitted, not served half-built, and the feed still answers.
    getMutualUserIds.mockRejectedValueOnce(new Error('oxy down'));
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'for_you' },
      user: { id: VIEWER },
    } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);
    expect(engineRun).toHaveBeenCalledOnce();
    expect((res.body as { success: boolean }).success).toBe(true);
    expect(capturedContext?.mutualIds).toBeUndefined();
  });

  it.each([
    ['mutuals', () => getMutualUserIds.mockRejectedValueOnce(new Error('oxy down'))],
    [
      'friends_of_friends',
      () => getFollowsOfFollowsIds.mockRejectedValueOnce(new Error('oxy down')),
    ],
    ['following', () => getFollowing.mockRejectedValueOnce(new Error('oxy down'))],
    ['following_direct', () => getFollowing.mockRejectedValueOnce(new Error('oxy down'))],
    ['following_videos', () => getFollowing.mockRejectedValueOnce(new Error('oxy down'))],
    ['friends_popular', () => getFollowing.mockRejectedValueOnce(new Error('oxy down'))],
  ])(
    'a %s feed answers a retryable 503, not an empty page, when Oxy fails',
    async (descriptor, failOxy) => {
      failOxy();
      const req = {
        accessToken: 'test-viewer-session',
        query: { descriptor },
        // A viewer no other case warmed: a cached relation list would (rightly)
        // outlive the failure we are injecting.
        user: { id: `${VIEWER}-${descriptor}` },
      } as never;
      const res = makeRes();
      await mtnFeedController.getFeed(req, res as never);
      expect(res.statusCode).toBe(503);
      expect(res.body).toMatchObject({
        success: false,
        error: { code: 'SOCIAL_GRAPH_UNAVAILABLE' },
      });
      expect(engineRun).not.toHaveBeenCalled();
    },
  );

  it('distinguishes a delegated two-hop refusal from a retryable outage', async () => {
    getFollowsOfFollowsIds.mockRejectedValueOnce(
      Object.assign(new Error('unsupported graph'), { code: 'SERVICE_DELEGATION_NOT_AUTHORIZED' }),
    );
    const res = makeRes();
    await mtnFeedController.getFeed(
      {
        accessToken: 'test-viewer-session',
        query: { descriptor: 'friends_of_friends' },
        user: { id: VIEWER },
      } as never,
      res as never,
    );
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ error: { code: 'SERVICE_DELEGATION_NOT_AUTHORIZED' } });
    expect(engineRun).not.toHaveBeenCalled();
  });

  it('uses the resolved Following graph for a protected Home viewer', async () => {
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'for_you' },
      user: { id: VIEWER, ageBand: 'teen' },
    } as never;
    await mtnFeedController.getFeed(req, makeRes() as never);
    expect(engineRun).toHaveBeenCalledOnce();
    expect(getMutualUserIds).not.toHaveBeenCalled();
    expect(getFollowsOfFollowsIds).not.toHaveBeenCalled();
  });

  it('does NOT compute mutualIds for a descriptor that uses neither (following)', async () => {
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'following' },
      user: { id: VIEWER },
    } as never;
    await mtnFeedController.getFeed(req, makeRes() as never);
    expect(capturedContext?.mutualIds).toBeUndefined();
    expect(getMutualUserIds).not.toHaveBeenCalled();
  });

  it('builds fofIds for a friends_of_friends descriptor', async () => {
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'friends_of_friends' },
      user: { id: VIEWER },
    } as never;
    await mtnFeedController.getFeed(req, makeRes() as never);
    expect(capturedContext?.fofIds).toEqual(['oxyfof']);
  });

  it('does NOT compute mutualIds for an anonymous mutuals request', async () => {
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'mutuals' },
      user: undefined,
    } as never;
    await mtnFeedController.getFeed(req, makeRes() as never);
    expect(capturedContext?.mutualIds).toBeUndefined();
  });
});

afterEach(async () => {
  await clearFederationScope(scope);
});
