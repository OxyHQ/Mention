import { adultSafetyFixture } from '../helpers/adultSafety';
import { lookupManyOf } from '../helpers/oxyLookup';
// Hydration reads the shown community notes for every post it renders. That is
// CrowdSource behind the real workload transport, whose first act is a POST to
// Oxy's workload challenge — a network round trip no budget here is about.
vi.mock('../../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ communityNotes: { shown: async () => [] } }),
}));
/**
 * Oxy call budget for one `GET /search` request.
 *
 * Search is fired from a search box as the viewer types, and every Oxy call on
 * its path is a network round trip to another service. Nothing in this
 * repository pinned an Oxy call count for search, so nobody could say whether a
 * change to the path added one. This file is that number, written down before
 * the search overhaul changes it, so every later claim about search's Oxy cost
 * is a diff against a measurement rather than an assertion.
 *
 * ## What the numbers here are, and what they are not
 *
 * A non-empty search needs the viewer's blocked, restricted, following and
 * follower sets. The route shares one resolution with every hydration batch,
 * including the following list an `exclude-following` mute rule needs.
 *
 * ## Why a spy on the client, and not the metrics registry
 *
 * Same reason `feedEngineViewerGraphBudget.test.ts` gives: `oxy_call_duration_ms` is
 * recorded from a patch on `HttpService`'s prototype, reached only through a
 * real `OxyServices` making a real request, so under a mocked client it records
 * nothing and a budget read from it would pass at zero whatever the route did.
 * The spy is sound because every Oxy read on this path goes through the one
 * client object `createScopedOxyClient` hands back, and this test owns it.
 *
 * Counts are asserted as EQUALITIES so a failure reports how many calls leaked
 * rather than just that some did.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

import { eq } from 'drizzle-orm';

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { muteWords } from '../../db/schema/engagement';
import type { CacheComputeRequest } from '../../utils/cache';
import { clearFederationScope, federationScope, seedPost } from '../helpers/federationFixtures';

const scope = federationScope('search-oxy-call-budget');

/** Every Oxy read the search path can make, counted per call. */
const calls = {
  // Bare arrays, not `{ data: [] }`: `readPrivacyList` maps over the return
  // value directly, and a wrapped shape throws — which the fail-closed contract
  // turns into a 500 rather than an empty list, so the mock's shape is itself
  // load-bearing here.
  getUserFollowing: vi.fn(async (): Promise<unknown> => []),
  getUserFollowers: vi.fn(async () => []),
  getBlockedUsers: vi.fn(async () => []),
  getRestrictedUsers: vi.fn(async () => []),
  // Oxy's public projection: no `languages` on another person's profile.
  getUsersByIds: vi.fn(async (ids: string[]) =>
    ids.map((id) => ({ id, username: `u${id.slice(-6)}`, name: {} })),
  ),
  getMe: vi.fn(async () => ({ id: VIEWER, languages: ['es-ES'] })),
  getClarityDocuments: vi.fn(async () => []),
};

/** The namespaced Oxy client the search path sees, wired to the counters above. */
const oxyClient = {
  safety: adultSafetyFixture(),
  follows: { following: calls.getUserFollowing, followers: calls.getUserFollowers },
  privacy: { blocked: calls.getBlockedUsers, restricted: calls.getRestrictedUsers },
  // Hydration resolves authors through `lookupMany`, answered by the SAME
  // counter. Without it every author fell to the per-id `users.get` fallback on
  // the REAL runtime client — an HTTP request to Oxy on every search.
  users: {
    getMany: calls.getUsersByIds,
    lookupMany: lookupManyOf(calls.getUsersByIds),
    me: calls.getMe,
  },
  getClarityDocuments: calls.getClarityDocuments,
};

const { languagesStore, relationBatches } = vi.hoisted(() => ({
  languagesStore: new Map<string, unknown>(),
  relationBatches: vi.fn(),
}));

// Only the viewer-languages cache gets a store (the suite has no Redis), so a
// warm request is observable; every other cache stays a miss, as the graph
// budgets below assume.
vi.mock('../../utils/cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/cache')>();
  const { createMemoryCache } = await import('../helpers/memoryCache');
  return {
    ...actual,
    createCache: (config: Parameters<typeof actual.createCache>[0]) => {
      if (config.name === 'ViewerLanguagesCache') return createMemoryCache(languagesStore);
      const cache = actual.createCache(config);
      if (config.name !== 'viewerRelationsCache') return cache;
      return {
        ...cache,
        getOrComputeEach<T>(requests: readonly CacheComputeRequest<T>[]) {
          relationBatches(requests.map((request) => request.key));
          return cache.getOrComputeEach(requests);
        },
      };
    },
  };
});

vi.mock('../../utils/oxyHelpers', async () => ({
  // BOTH factories hand back the same object, so a call made through either
  // seam lands in the same counters — otherwise a leak could hide behind the
  // service client while the scoped one looked clean.
  createScopedOxyClient: () => oxyClient,
  getServiceOxyClient: () => oxyClient,
  getRuntimeOxyClient: () => oxyClient,
  ...(await import('../helpers/accountAccess')).rosterMocks(() => oxyClient),
}));

const VIEWER = 'search-budget-viewer';

let app: express.Express;

beforeAll(async () => {
  await connectPostgres();
  const searchRoutes = (await import('../../routes/search')).default;
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: { id: string } }).user = { id: VIEWER };
    req.headers.authorization = req.user ? 'Bearer test-viewer-session' : undefined;
    // What `oxy.middleware.auth()` sets beside the user: the VERIFIED bearer.
    (req as { accessToken?: string }).accessToken = req.user ? 'test-viewer-session' : undefined;
    next();
  });
  app.use('/search', searchRoutes);
});

afterAll(async () => {
  await clearFederationScope(scope);
  await closePostgres();
});

beforeEach(() => {
  for (const spy of Object.values(calls)) spy.mockClear();
  relationBatches.mockClear();
  languagesStore.clear();
});

describe('GET /search Oxy call budget', () => {
  it('resolves each viewer-graph read exactly ONCE per request', async () => {
    await seedPost(scope, {
      oxyUserId: scope.user('author'),
      content: {
        variants: [{ source: 'author', tag: 'en', text: 'a budget probe about gardening' }],
      },
    });

    await request(app).get('/search').query({ query: 'gardening', type: 'posts' }).expect(200);

    // The four the viewer's safety and graph context needs. Each must be ONE:
    // more than one means a second resolver ran on the same request. Today
    // `buildViewerContext` is the only one, and this is what pins that.
    expect(calls.getUserFollowing).toHaveBeenCalledTimes(1);
    expect(calls.getUserFollowers).toHaveBeenCalledTimes(1);
    expect(calls.getBlockedUsers).toHaveBeenCalledTimes(1);
    expect(calls.getRestrictedUsers).toHaveBeenCalledTimes(1);
  });

  it('shares the following read with mute filtering across hydration batches', async () => {
    const followedAuthor = scope.user('followed');
    calls.getUserFollowing.mockResolvedValueOnce([{ id: followedAuthor }]);
    await getDb()
      .insert(muteWords)
      .values({
        userId: VIEWER,
        value: 'spoiler',
        targets: ['content'],
        actorTarget: 'exclude-following',
      });

    try {
      const visible = await seedPost(scope, {
        oxyUserId: followedAuthor,
        createdAt: new Date('2026-01-01'),
        content: {
          variants: [{ source: 'author', tag: 'en', text: 'a fuchsias spoiler' }],
        },
      });
      // These two rows fill the first candidate window for limit=1. The
      // muted-word filter rejects both and must hydrate the older row next.
      for (const createdAt of [new Date('2026-01-02'), new Date('2026-01-03')]) {
        await seedPost(scope, {
          oxyUserId: scope.user('stranger'),
          createdAt,
          content: {
            variants: [{ source: 'author', tag: 'en', text: 'another fuchsias spoiler' }],
          },
        });
      }

      const response = await request(app)
        .get('/search')
        .query({ query: 'fuchsias', type: 'posts', limit: 1 })
        .expect(200);
      expect(response.body.posts.map((post: { id: string }) => post.id)).toEqual([visible.id]);

      expect({
        following: calls.getUserFollowing.mock.calls.length,
        followers: calls.getUserFollowers.mock.calls.length,
        blocked: calls.getBlockedUsers.mock.calls.length,
        restricted: calls.getRestrictedUsers.mock.calls.length,
      }).toEqual({ following: 1, followers: 1, blocked: 1, restricted: 1 });
      expect(relationBatches).toHaveBeenCalledTimes(1);
      expect(relationBatches.mock.calls[0]?.[0]).toHaveLength(4);
    } finally {
      await getDb().delete(muteWords).where(eq(muteWords.userId, VIEWER));
    }
  });

  it('does not resolve the viewer relations for an empty search with a mute rule', async () => {
    await getDb()
      .insert(muteWords)
      .values({
        userId: VIEWER,
        value: 'spoiler',
        targets: ['content'],
        actorTarget: 'exclude-following',
      });
    try {
      const response = await request(app)
        .get('/search')
        .query({ query: 'vioxylemperfprobe', type: 'posts' })
        .expect(200);
      expect(response.body.posts).toEqual([]);
      expect(calls.getUserFollowing).not.toHaveBeenCalled();
      expect(calls.getUserFollowers).not.toHaveBeenCalled();
      expect(calls.getBlockedUsers).not.toHaveBeenCalled();
      expect(calls.getRestrictedUsers).not.toHaveBeenCalled();
      expect(relationBatches).not.toHaveBeenCalled();
    } finally {
      await getDb().delete(muteWords).where(eq(muteWords.userId, VIEWER));
    }
  });

  it('fails closed when the shared lookup cannot read the block list', async () => {
    calls.getBlockedUsers.mockRejectedValueOnce(new Error('Privacy service unavailable'));
    await seedPost(scope, {
      oxyUserId: scope.user('privacy-check-author'),
      content: { variants: [{ source: 'author', tag: 'en', text: 'a probe about silphiums' }] },
    });

    const response = await request(app)
      .get('/search')
      .query({ query: 'silphiums', type: 'posts' })
      .expect(503);
    expect(response.body.error.code).toBe('PRIVACY_CONTEXT_UNAVAILABLE');
    expect(response.body.posts).toBeUndefined();
  });

  it("reads the viewer's languages once, then serves a warm viewer with no Oxy call", async () => {
    // `buildLanguageCandidates` needs the VIEWER's account languages, which no
    // request header carries, from their owner profile — the public identity
    // Mention caches per author has no `languages`. A cold viewer costs one read;
    // after that the per-viewer cache answers until Oxy's invalidation evicts it.
    await seedPost(scope, {
      oxyUserId: scope.user('author3'),
      content: {
        variants: [
          { source: 'author', tag: 'en', text: 'a budget probe about llamas' },
          { source: 'author', tag: 'es', text: 'una prueba sobre llamas' },
        ],
      },
    });
    const search = () =>
      request(app)
        .get('/search')
        .set('Accept-Language', 'es-ES')
        .query({ query: 'llamas', type: 'posts' })
        .expect(200);

    await search();
    expect(calls.getMe).toHaveBeenCalledTimes(1);

    calls.getMe.mockClear();
    await search();
    expect(calls.getMe).toHaveBeenCalledTimes(0);
  });

  it('asks Oxy nothing at all for an anonymous viewer', async () => {
    const anonymous = express();
    anonymous.use(express.json());
    anonymous.use('/search', (await import('../../routes/search')).default);

    await request(anonymous)
      .get('/search')
      .query({ query: 'gardening', type: 'posts' })
      .expect(200);

    expect(calls.getUserFollowing).toHaveBeenCalledTimes(0);
    expect(calls.getUserFollowers).toHaveBeenCalledTimes(0);
    expect(calls.getBlockedUsers).toHaveBeenCalledTimes(0);
    expect(calls.getRestrictedUsers).toHaveBeenCalledTimes(0);
  });
});
