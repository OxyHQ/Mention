import { adultSafetyFixture } from './helpers/adultSafety';
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * The MTN feed controller resolves a FeedDefinition and runs the FeedEngine for
 * engine-owned descriptors; unknown descriptors → 400. The engine + heavy loads
 * are mocked so this focuses on the controller's resolve → run → respond flow.
 */

const engineRun = vi.fn(async (_definition?: unknown, _context?: Record<string, unknown>) => ({
  slices: [],
  items: [{ id: 'p1', user: { id: 'u1', username: 'ana' } }],
  hasMore: false,
  nextCursor: undefined as string | undefined,
  totalCount: 1,
}));
vi.mock('../mtn/feed/engine/FeedEngine', () => ({
  feedEngine: {
    run: (...a: unknown[]) => engineRun(...(a as [])),
  },
}));

const canReadWatchAnchor = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: canReadWatchAnchor,
}));

vi.mock('../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    getUserFollowing: vi.fn(async () => ({ data: [] })),
  }),
}));
vi.mock('../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    getBlockedUsers: vi.fn(async () => []),
    getRestrictedUsers: vi.fn(async () => []),
    getUserFollowing: vi.fn(async () => ({ data: [] })),
    getUserFollowers: vi.fn(async () => ({ data: [] })),
    getMutualUserIds: vi.fn(async () => []),
    follows: {
      following: vi.fn(async () => ({ data: [] })),
      followers: vi.fn(async () => ({ data: [] })),
      mutualIds: vi.fn(async () => []),
      followsOfFollowsIds: vi.fn(async () => []),
    },
  }),
}));

const privacy = vi.hoisted(() => ({
  // A WHOLE `PrivacyState`: the controller threads `blockedUserIds` and
  // `restrictedUserIds` into hydration, so a mock carrying only the exclusion
  // set stands in for a value the type says cannot exist.
  loadPrivacyState: vi.fn(async () => ({
    blockedUserIds: new Set<string>(),
    mutedUserIds: new Set<string>(),
    restrictedUserIds: new Set<string>(),
    excludedUserIds: new Set<string>(),
  })),
}));
vi.mock('../mtn/UserPrivacyManager', async (importOriginal) => {
  const original = await importOriginal<typeof import('../mtn/UserPrivacyManager')>();
  return {
    UserPrivacyManager: {
      loadPrivacyState: privacy.loadPrivacyState,
      excludesPost: original.UserPrivacyManager.excludesPost,
    },
  };
});
const oxyHelpers = vi.hoisted(() => ({
  createScopedOxyClient: vi.fn((_req?: unknown): unknown => undefined),
}));
vi.mock('../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ safety: adultSafetyFixture() }),
  createScopedOxyClient: oxyHelpers.createScopedOxyClient,
}));
const getSubscribedListMemberIds = vi.hoisted(() => vi.fn(async () => []));
vi.mock('../services/accounts/ListSubscriptionService', () => ({
  listSubscriptionService: { getSubscribedListMemberIds },
}));
/**
 * Whether the profile's owner has a lane that removes posts from their profile.
 *
 * Mocked at the SERVICE, not at a model or a table: `laneVisibility` is the seam
 * the controller actually calls, and it is the whole of what this file needs
 * from lanes — the engine above is mocked, so no lane-filtered query runs here.
 * Defaults to "no lanes", so every pre-lane expectation below is unchanged; the
 * curation case drives it to `true`.
 */
const laneExists = vi.hoisted(() => vi.fn(async (): Promise<boolean> => false));
vi.mock('../services/feed/laneVisibility', () => ({
  ownerHasProfileAffectingLane: laneExists,
}));
const getUserBehavior = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../services/feed/UserPreferenceService', () => ({
  userPreferenceService: {
    getUserBehavior,
    getTopRegion: vi.fn(() => undefined),
  },
}));

const getSeenPostIds = vi.hoisted(() => vi.fn(async (_userId: string) => ['seen-post']));
vi.mock('../services/feed/FeedSeenPostsService', () => ({
  feedSeenPostsService: { getSeenPostIds },
}));

// Driveable anon-feed cache: read defaults to a miss so the engine still runs
// (existing tests unaffected); individual tests override to assert hit/gating.
const anonCache = vi.hoisted(() => ({
  read: vi.fn(async (): Promise<unknown> => null),
  readStale: vi.fn(async (): Promise<unknown> => null),
  write: vi.fn(async (): Promise<void> => undefined),
  buildKey: vi.fn((): string => 'anon-key'),
  // Every request leads its own build unless a test says otherwise.
  claimBuild: vi.fn(() => ({ role: 'lead' as const, settle: vi.fn() })),
}));
vi.mock('../services/feed/anonFeedCache', () => ({ anonFeedCache: anonCache }));

// Federated sync-on-view: the side effect an empty author feed triggers. Defaults
// to "nothing to sync" so unrelated tests are unaffected.
const syncOnProfileView = vi.hoisted(() => vi.fn(async (): Promise<boolean> => false));
const refreshOnProfileView = vi.hoisted(() => vi.fn());
vi.mock('../connectors/federatedProfileSync', () => ({
  federatedProfileSync: { syncOnProfileView, refreshOnProfileView },
}));

import * as feedContext from '../mtn/feed/feedContext';
import { mtnFeedController } from '../mtn/controllers/feed.controller';

interface MockRes {
  statusCode: number;
  body: unknown;
  /** How many times a body was sent: a second answer on one request is a bug. */
  sent: number;
  headersSent: boolean;
  status: (c: number) => MockRes;
  json: (b: unknown) => MockRes;
}
function makeRes(): MockRes {
  const res: MockRes = {
    statusCode: 200,
    body: undefined,
    sent: 0,
    headersSent: false,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      this.sent += 1;
      this.headersSent = true;
      return this;
    },
  };
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('MtnFeedController.getFeed → engine', () => {
  it.each([
    ['author|profile', 0],
    ['author|profile|likes', 0],
    ['author|profile|mentions', 0],
    ['for_you', 1],
    ['following', 1],
  ])('bounds list and behavior reads for %s at %i each', async (descriptor, reads) => {
    const viewerId = 'profile-read-viewer';
    const res = makeRes();
    await mtnFeedController.getFeed(
      {
        accessToken: 'test-viewer-session',
        query: { descriptor },
        user: { id: viewerId },
      } as never,
      res as never,
    );

    expect(res.statusCode).toBe(200);
    expect(engineRun).toHaveBeenCalledOnce();
    expect(privacy.loadPrivacyState).toHaveBeenCalledOnce();
    expect(getSubscribedListMemberIds).toHaveBeenCalledTimes(reads);
    expect(getUserBehavior).toHaveBeenCalledTimes(reads);
  });

  it('removes real privacy mutes and Oxy blocks from bell intent before the engine', async () => {
    const contextSpy = vi.spyOn(feedContext, 'loadViewerFeedContext').mockResolvedValueOnce({
      currentUserId: 'bell-viewer',
      activitySubscribedAuthorIds: ['muted', 'blocked', 'hidden', 'eligible'],
      userBehavior: { hiddenAuthors: ['hidden'] },
    });
    privacy.loadPrivacyState.mockResolvedValueOnce({
      mutedUserIds: new Set(['muted']),
      blockedUserIds: new Set(['blocked']),
      restrictedUserIds: new Set(),
      excludedUserIds: new Set(['muted', 'blocked']),
    });
    try {
      const res = makeRes();
      await mtnFeedController.getFeed(
        {
          accessToken: 'session',
          query: { descriptor: 'for_you' },
          user: { id: 'bell-viewer' },
        } as never,
        res as never,
      );
      expect(res.statusCode).toBe(200);
      expect(engineRun.mock.calls[0]?.[1]).toMatchObject({
        activitySubscribedAuthorIds: ['eligible'],
      });
    } finally {
      contextSpy.mockRestore();
    }
  });

  it.each([
    ['following', undefined, 'chronological'],
    ['following', 'relevance', 'ranked'],
    ['following', 'chronological', 'chronological'],
    ['following_direct', 'relevance', 'chronological'],
  ])('resolves %s with sort %s to %s', async (descriptor, sort, mode) => {
    const res = makeRes();
    await mtnFeedController.getFeed(
      {
        accessToken: 'test-viewer-session',
        query: { descriptor, sort },
        user: { id: 'following-sort-viewer' },
      } as never,
      res as never,
    );
    expect(res.statusCode).toBe(200);
    expect(engineRun).toHaveBeenCalledOnce();
    expect(engineRun.mock.calls[0]?.[0]).toMatchObject({ mode });
  });

  it('rejects an invalid Following override before running the feed', async () => {
    const res = makeRes();
    await mtnFeedController.getFeed(
      {
        accessToken: 'test-viewer-session',
        query: { descriptor: 'following', sort: 'popular' },
        user: { id: 'following-sort-viewer' },
      } as never,
      res as never,
    );
    expect(res.statusCode).toBe(400);
    expect(engineRun).not.toHaveBeenCalled();
  });

  it.each([
    ['for_you', 'adult', true],
    ['videos', 'adult', true],
    ['media', 'adult', true],
    ['following', 'adult', false],
    ['explore', 'adult', true],
    ['trending', 'adult', true],
    ['saved', 'adult', false],
    ['for_you', 'teen', false],
  ])(
    'prefetches seen posts only if %s for %s uses them (%s)',
    async (descriptor, ageBand, enabled) => {
      const res = makeRes();
      const viewerId = 'seen-budget-viewer';
      await mtnFeedController.getFeed(
        {
          accessToken: 'test-viewer-session',
          query: { descriptor },
          user: { id: viewerId, ageBand },
        } as never,
        res as never,
      );

      expect(res.statusCode).toBe(200);
      expect(engineRun).toHaveBeenCalledOnce();
      const prefetch = engineRun.mock.calls[0]?.[1]?.seenPostIdsPrefetch;
      if (enabled) {
        expect(getSeenPostIds).toHaveBeenCalledExactlyOnceWith(viewerId);
        await expect(prefetch).resolves.toEqual(['seen-post']);
      } else {
        expect(getSeenPostIds).not.toHaveBeenCalled();
        expect(prefetch).toBeUndefined();
      }
    },
  );

  it('only prefetches overlap for the first anonymous Discover page', async () => {
    for (const cursor of [undefined, 'continuation']) {
      const res = makeRes();
      await mtnFeedController.getFeed(
        { query: { descriptor: 'explore', cursor } } as never,
        res as never,
      );
      expect(res.statusCode).toBe(200);
      const prefetch = engineRun.mock.calls.at(-1)?.[1]?.seenPostIdsPrefetch;
      if (cursor) expect(prefetch).toBeUndefined();
      else await expect(prefetch).resolves.toEqual([]);
    }
    expect(getSeenPostIds).not.toHaveBeenCalled();
  });

  it('runs the engine for a for_you descriptor and returns the response', async () => {
    const req = { query: { descriptor: 'for_you' }, user: undefined } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);
    expect(engineRun).toHaveBeenCalledOnce();
    const body = res.body as { success: boolean; data: { items: unknown[] } };
    expect(body.success).toBe(true);
    expect(body.data.items).toHaveLength(1);
  });

  it('uses the readable Watch anchor for one anonymous shelf without touching the catalog cache', async () => {
    const req = { query: { descriptor: 'videos', relatedTo: 'watch-post' } } as never;
    const res = makeRes();
    engineRun.mockResolvedValueOnce({
      slices: [],
      items: [{ id: 'p1', user: { id: 'u1', username: 'ana' } }],
      hasMore: true,
      nextCursor: 'another-page',
      totalCount: 1,
    });

    await mtnFeedController.getFeed(req, res as never);

    expect(canReadWatchAnchor).toHaveBeenCalledWith(req, 'watch-post');
    expect(engineRun.mock.calls[0]?.[0]).toMatchObject({
      execution: { seenPosts: false, sessionPagination: false, threadGrouping: false },
    });
    expect(engineRun.mock.calls[0]?.[1]).toMatchObject({
      videoFilters: { orientation: 'landscape', relatedTo: 'watch-post' },
    });
    expect(anonCache.buildKey).not.toHaveBeenCalled();
    expect(anonCache.write).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect((res.body as { data: unknown }).data).toMatchObject({ hasMore: false });
    expect((res.body as { data: unknown }).data).not.toHaveProperty('nextCursor');
  });

  it('returns 404 for an inaccessible Watch anchor before candidate generation', async () => {
    const req = { query: { descriptor: 'videos', relatedTo: 'hidden-post' } } as never;
    const res = makeRes();
    canReadWatchAnchor.mockResolvedValueOnce(false);

    await mtnFeedController.getFeed(req, res as never);

    expect(res.statusCode).toBe(404);
    expect(engineRun).not.toHaveBeenCalled();
  });

  it.each([
    { descriptor: 'videos', relatedTo: ['first', 'second'] },
    { descriptor: 'videos', relatedTo: 'anchor', cursor: 'a-page' },
    { descriptor: 'videos', relatedTo: 'anchor', orientation: 'portrait' },
    { descriptor: 'for_you', relatedTo: 'anchor' },
  ])('rejects invalid Watch shelf parameters: %j', async (query) => {
    const res = makeRes();
    await mtnFeedController.getFeed({ query } as never, res as never);
    expect(res.statusCode).toBe(400);
    expect(canReadWatchAnchor).not.toHaveBeenCalled();
    expect(engineRun).not.toHaveBeenCalled();
  });

  it.each(['all', 'square', 'vertical', ''])(
    'rejects a videos orientation no surface reads: %j',
    async (orientation) => {
      const res = makeRes();
      await mtnFeedController.getFeed(
        { query: { descriptor: 'videos', orientation } } as never,
        res as never,
      );
      expect(res.statusCode).toBe(400);
      expect(engineRun).not.toHaveBeenCalled();
    },
  );

  it.each(['portrait', 'landscape', 'LANDSCAPE'])('reads the %s lane', async (orientation) => {
    const res = makeRes();
    await mtnFeedController.getFeed(
      { query: { descriptor: 'videos', orientation } } as never,
      res as never,
    );
    expect(engineRun.mock.calls[0]?.[1]).toMatchObject({
      videoFilters: { orientation: orientation.toLowerCase() },
    });
  });

  it.each([
    ['explore', 'mtn:quote-v2:locale-v1:explore-v6:reco-v5'],
    ['media', 'mtn:quote-v2:locale-v1:media-v2:reco-v5'],
    ['videos', 'mtn:quote-v2:locale-v1:videos-v2:reco-v5'],
    ['for_you', 'mtn:quote-v2:locale-v1:reco-v5'],
    ['following', 'mtn:quote-v2:locale-v1'],
  ])(
    'versions anonymous %s quote hydration while preserving ranking cutovers',
    async (descriptor, namespace) => {
      const res = makeRes();
      await mtnFeedController.getFeed(
        { query: { descriptor }, user: undefined } as never,
        res as never,
      );
      expect(res.statusCode).toBe(200);
      expect(anonCache.buildKey).toHaveBeenCalledWith(
        expect.objectContaining({ namespace, type: descriptor }),
      );
    },
  );

  it('400s an invalid descriptor', async () => {
    const req = { query: { descriptor: 'not_a_feed' }, user: undefined } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);
    expect(res.statusCode).toBe(400);
    expect(engineRun).not.toHaveBeenCalled();
  });

  it('400s a missing descriptor', async () => {
    const req = { query: {}, user: undefined } as never;
    const res = makeRes();
    await mtnFeedController.getFeed(req, res as never);
    expect(res.statusCode).toBe(400);
  });

  it('threads the authenticated request Oxy client into privacy and feed context', async () => {
    const scopedOxyClient = {
      getBlockedUsers: vi.fn(async () => []),
      getRestrictedUsers: vi.fn(async () => []),
      getUserFollowing: vi.fn(async () => []),
      getUserFollowers: vi.fn(async () => []),
    };
    oxyHelpers.createScopedOxyClient.mockReturnValueOnce(scopedOxyClient);
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'for_you' },
      user: { id: 'viewer1' },
      headers: { authorization: 'Bearer viewer-token' },
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(privacy.loadPrivacyState).toHaveBeenCalledWith('viewer1', {
      oxyClient: scopedOxyClient,
    });
    const engineCall = engineRun.mock.calls[0] as unknown[] | undefined;
    expect(engineCall?.[1]).toEqual(
      expect.objectContaining({
        oxyClient: scopedOxyClient,
        privacyOxyClient: scopedOxyClient,
      }),
    );
  });
});

describe('MtnFeedController.getFeed → federated profile sync-on-view', () => {
  /** Make the engine return an empty page (the discovery trigger). */
  function engineReturnsEmpty(): void {
    engineRun.mockResolvedValueOnce({
      slices: [],
      items: [],
      hasMore: false,
      nextCursor: undefined,
      totalCount: 0,
    });
  }

  it('syncs the author and marks the page pending when a profile feed comes back empty', async () => {
    engineReturnsEmpty();
    syncOnProfileView.mockResolvedValueOnce(true);
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'author|fed1' },
      user: { id: 'viewer1' },
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(syncOnProfileView).toHaveBeenCalledWith('fed1', { signedIn: true, crawler: false });
    const body = res.body as { data: { pending?: boolean } };
    expect(body.data.pending).toBe(true);
  });

  it('passes the author id through for a tab-scoped descriptor', async () => {
    engineReturnsEmpty();
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'author|fed1|media' },
      user: { id: 'viewer1' },
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(syncOnProfileView).toHaveBeenCalledWith('fed1', { signedIn: true, crawler: false });
  });

  it('leaves the page un-pending when the author has nothing left to sync', async () => {
    engineReturnsEmpty();
    syncOnProfileView.mockResolvedValueOnce(false);
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'author|local1' },
      user: { id: 'viewer1' },
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    const body = res.body as { data: { pending?: boolean } };
    expect(body.data.pending).toBeUndefined();
  });

  it('refreshes a profile that already has posts without marking it pending', async () => {
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'author|fed1' },
      user: { id: 'viewer1' },
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(syncOnProfileView).not.toHaveBeenCalled();
    expect(refreshOnProfileView).toHaveBeenCalledWith('fed1', { signedIn: true, crawler: false });
    const body = res.body as { data: { pending?: boolean } };
    expect(body.data.pending).toBeUndefined();
  });

  it('does not sync on a later page — an empty page 2 is just the end of the feed', async () => {
    engineReturnsEmpty();
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'author|fed1', cursor: '123:abc' },
      user: { id: 'viewer1' },
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(syncOnProfileView).not.toHaveBeenCalled();
  });

  it('does not sync for a non-author descriptor', async () => {
    engineReturnsEmpty();
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'for_you' },
      user: { id: 'viewer1' },
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(syncOnProfileView).not.toHaveBeenCalled();
  });

  it('does not sync when the author curated their profile empty with lanes', async () => {
    // An empty first page used to mean "nobody has imported this actor's posts".
    // With lanes it can also mean the author tucked every post off the tab —
    // curation, not missing federated data. `syncOnProfileView` would answer
    // `false` for a local author anyway, but it calls `runInBackground`
    // unconditionally, which costs an Oxy `getUserById` per profile view.
    engineReturnsEmpty();
    laneExists.mockResolvedValueOnce(true);
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'author|local1' },
      user: { id: 'viewer1' },
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(syncOnProfileView).not.toHaveBeenCalled();
    const body = res.body as { data: { pending?: boolean } };
    expect(body.data.pending).toBeUndefined();
  });

  it('never caches a pending page for anonymous viewers', async () => {
    engineReturnsEmpty();
    syncOnProfileView.mockResolvedValueOnce(true);
    const req = { query: { descriptor: 'author|fed1' }, user: undefined } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    // Caching it would pin every anonymous viewer to the "still importing"
    // answer for the whole TTL, long after the posts have landed.
    expect(anonCache.write).not.toHaveBeenCalled();
  });

  it('tells the sync a crawler is looking, and keeps its empty profile page from people', async () => {
    engineReturnsEmpty();
    const req = {
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
      },
      query: { descriptor: 'author|fed1' },
      user: undefined,
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(syncOnProfileView).toHaveBeenCalledWith('fed1', { signedIn: false, crawler: true });
    // The crawler's view imported nothing: the next signed-out reader builds the
    // page and starts the import.
    expect(anonCache.write).not.toHaveBeenCalled();
  });

  it("keeps a crawler's profile page that has posts", async () => {
    const req = {
      headers: { 'x-verified-bot': '1' },
      query: { descriptor: 'author|fed1' },
      user: undefined,
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(refreshOnProfileView).toHaveBeenCalledWith('fed1', { signedIn: false, crawler: true });
    expect(anonCache.write).toHaveBeenCalledOnce();
  });
});

describe('MtnFeedController.getFeed → anonymous cache', () => {
  it('reads the mtn-namespaced anon cache before the engine and writes it after a miss', async () => {
    anonCache.read.mockResolvedValueOnce(null);
    const req = { query: { descriptor: 'for_you' }, user: undefined } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(anonCache.buildKey).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: 'mtn:quote-v2:locale-v1:reco-v5', type: 'for_you' }),
    );
    expect(anonCache.read).toHaveBeenCalledWith(
      'anon-key',
      expect.objectContaining({ accepted: expect.any(Array) }),
      expect.any(Number),
      // The reader's proven country (none here): the shared page is re-checked against it.
      null,
    );
    expect(anonCache.readStale).not.toHaveBeenCalled();
    expect(engineRun).toHaveBeenCalledOnce();
    // The freshly built page is persisted for the next anonymous viewer.
    expect(anonCache.write).toHaveBeenCalledWith(
      'anon-key',
      expect.objectContaining({
        page: expect.objectContaining({ items: expect.any(Array) }),
        revisions: expect.any(Object),
      }),
      { degraded: false, keepSeconds: 15 * 60 },
    );
  });

  it("keeps Explore's anonymous first page a day, and its cursor pages the default time", async () => {
    anonCache.read.mockResolvedValue(null);

    await mtnFeedController.getFeed(
      { query: { descriptor: 'explore' }, user: undefined } as never,
      makeRes() as never,
    );
    expect(anonCache.write).toHaveBeenLastCalledWith('anon-key', expect.anything(), {
      degraded: false,
      keepSeconds: 24 * 60 * 60,
    });

    await mtnFeedController.getFeed(
      { query: { descriptor: 'explore', cursor: 'c1' }, user: undefined } as never,
      makeRes() as never,
    );
    expect(anonCache.write).toHaveBeenLastCalledWith('anon-key', expect.anything(), {
      degraded: false,
      keepSeconds: 15 * 60,
    });
  });

  it('keeps a page whose author Oxy could not resolve only as a degraded stale page', async () => {
    anonCache.read.mockResolvedValueOnce(null);
    engineRun.mockResolvedValueOnce({
      slices: [],
      items: [{ id: 'p1', user: { id: 'u1', username: '' } }],
      hasMore: false,
      nextCursor: undefined,
      totalCount: 1,
    });
    const req = { query: { descriptor: 'for_you' }, user: undefined } as never;

    await mtnFeedController.getFeed(req, makeRes() as never);

    // The page records an Oxy failure, not the feed: serving it as fresh would show
    // "Unknown user" to every reader after Oxy recovered, so it is stored flagged
    // `degraded` (served only as the stale page of last resort).
    expect(anonCache.write).toHaveBeenCalledWith('anon-key', expect.anything(), {
      degraded: true,
      keepSeconds: 15 * 60,
    });
  });

  /**
   * The reader's languages are part of the anon cache IDENTITY.
   *
   * An anonymous feed is SHARED, and an anonymous reader's languages now come
   * from their request — so two readers with different locales get genuinely
   * different pages. Leave the languages out of the key and they collapse onto
   * whichever one warmed the entry first: a Spanish reader served the German
   * reader's feed, which is precisely the bug the whole change exists to fix,
   * reintroduced one layer up where no query-level test would ever see it.
   */
  it("keys the anon cache on the reader's languages", async () => {
    anonCache.read.mockResolvedValue(null);
    const res = makeRes();
    const withLanguages = {
      query: { descriptor: 'for_you' },
      user: undefined,
      acceptsLanguages: () => ['es-ES', 'en-US'],
    } as never;

    await mtnFeedController.getFeed(withLanguages, res as never);

    expect(anonCache.buildKey).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'for_you', languages: ['es-ES', 'en-US'] }),
    );
  });

  /**
   * The other half of the contract: a reader who declared NOTHING must not be
   * given a language-scoped key, or every such reader gets their own cache entry
   * and the shared cache stops being shared.
   */
  it('keys an undeclared anonymous reader on an EMPTY language set', async () => {
    anonCache.read.mockResolvedValue(null);
    const req = { query: { descriptor: 'for_you' }, user: undefined } as never;

    await mtnFeedController.getFeed(req, makeRes() as never);

    expect(anonCache.buildKey).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'for_you', languages: [] }),
    );
  });

  it('returns the cached page on a hit without running the engine', async () => {
    const cached = {
      slices: [],
      items: [{ id: 'cachedPost', user: { id: 'u9' } }],
      hasMore: false,
      totalCount: 1,
    };
    anonCache.read.mockResolvedValueOnce({ freshness: 'fresh', page: cached });
    const req = { query: { descriptor: 'for_you' }, user: undefined } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(engineRun).not.toHaveBeenCalled();
    expect(anonCache.write).not.toHaveBeenCalled();
    expect(res.body).toEqual({ success: true, data: cached });
  });

  describe('a page past its freshness is served at once and refreshed by one request', () => {
    const stale = { slices: [], items: [{ id: 'stalePost' }], hasMore: false, totalCount: 1 };
    const anon = { query: { descriptor: 'for_you' }, user: undefined } as never;

    it('answers with the stale page, then rebuilds and writes without a second answer', async () => {
      anonCache.read.mockResolvedValueOnce({ freshness: 'stale', page: stale });
      const settle = vi.fn();
      anonCache.claimBuild.mockReturnValueOnce({ role: 'lead', settle });
      const res = makeRes();

      await mtnFeedController.getFeed(anon, res as never);

      expect(res.body).toEqual({ success: true, data: stale });
      expect(res.sent).toBe(1);
      expect(engineRun).toHaveBeenCalledOnce();
      expect(anonCache.readStale).not.toHaveBeenCalled();
      expect(anonCache.write).toHaveBeenCalledOnce();
      expect(settle).toHaveBeenCalledWith(expect.objectContaining({ page: expect.any(Object) }));
    });

    it('preserves the last usable topic head across an empty refresh without extending its expiry', async () => {
      const topic = { query: { descriptor: 'topic|physics' }, user: undefined } as never;
      anonCache.read.mockResolvedValueOnce({ freshness: 'stale', page: stale });
      engineRun.mockResolvedValueOnce({ slices: [], items: [], hasMore: false, totalCount: 0 });
      const res = makeRes();
      await mtnFeedController.getFeed(topic, res as never);
      expect(res.body).toEqual({ success: true, data: stale });
      expect(res.sent).toBe(1);
      expect(engineRun).toHaveBeenCalledOnce();
      expect(anonCache.write).not.toHaveBeenCalled();
    });

    it('keeps a cold empty topic page only for the short retry interval', async () => {
      const topic = { query: { descriptor: 'topic|physics' }, user: undefined } as never;
      anonCache.read.mockResolvedValueOnce(null);
      engineRun.mockResolvedValueOnce({ slices: [], items: [], hasMore: false, totalCount: 0 });
      await mtnFeedController.getFeed(topic, makeRes() as never);
      expect(anonCache.write).toHaveBeenCalledWith('anon-key', expect.anything(), {
        degraded: false,
        keepSeconds: 15,
      });
    });

    it('does not build a second copy while another request is refreshing', async () => {
      anonCache.read.mockResolvedValueOnce({ freshness: 'stale', page: stale });
      anonCache.claimBuild.mockReturnValueOnce({
        role: 'join',
        result: new Promise(() => {}),
      } as never);
      const res = makeRes();

      await mtnFeedController.getFeed(anon, res as never);

      expect(res.body).toEqual({ success: true, data: stale });
      expect(res.sent).toBe(1);
      expect(engineRun).not.toHaveBeenCalled();
    });

    it('keeps the stale page and answers once when the refresh fails', async () => {
      anonCache.read.mockResolvedValueOnce({ freshness: 'stale', page: stale });
      anonCache.claimBuild.mockReturnValueOnce({ role: 'lead', settle: vi.fn() });
      engineRun.mockRejectedValueOnce(new Error('statement timeout'));
      const res = makeRes();

      await mtnFeedController.getFeed(anon, res as never);

      expect(res.body).toEqual({ success: true, data: stale });
      expect(res.sent).toBe(1);
      expect(res.statusCode).toBe(200);
      expect(anonCache.write).not.toHaveBeenCalled();
    });
  });

  describe('Explore after a change of recommendation rules', () => {
    const previous = { slices: [], items: [{ id: 'oldRules' }], hasMore: false, totalCount: 1 };
    const explore = (cursor?: string) =>
      ({ query: { descriptor: 'explore', cursor }, user: undefined }) as never;

    /** Only the previous rules namespace holds a page. */
    function keepOnlyThePreviousPage(): void {
      anonCache.buildKey.mockImplementation(
        ((input: { namespace: string }) => input.namespace) as never,
      );
      anonCache.read.mockResolvedValue(null);
      anonCache.readStale.mockImplementation((async (key: string) =>
        key === 'mtn:quote-v2:locale-v1:explore-v6:reco-v4' ? previous : null) as never);
    }

    afterEach(() => {
      anonCache.buildKey.mockImplementation(() => 'anon-key');
      anonCache.readStale.mockImplementation(async () => null);
    });

    it('stands in with the previous first page while a screened one is built', async () => {
      keepOnlyThePreviousPage();
      const res = makeRes();

      await mtnFeedController.getFeed(explore(), res as never);

      expect(res.body).toEqual({ success: true, data: previous });
      expect(res.sent).toBe(1);
      expect(anonCache.readStale).toHaveBeenLastCalledWith(
        'mtn:quote-v2:locale-v1:explore-v6:reco-v4',
        expect.anything(),
        { withoutContinuation: true, country: null },
      );
      expect(engineRun).toHaveBeenCalledOnce();
      expect(anonCache.write).toHaveBeenCalledWith(
        'mtn:quote-v2:locale-v1:explore-v6:reco-v5',
        expect.anything(),
        expect.anything(),
      );
    });

    it('never stands in for a later page', async () => {
      keepOnlyThePreviousPage();

      await mtnFeedController.getFeed(explore('fs1:next'), makeRes() as never);

      expect(anonCache.readStale).not.toHaveBeenCalled();
    });

    it('builds live when the previous page cannot be re-authorized', async () => {
      keepOnlyThePreviousPage();
      anonCache.readStale.mockImplementation((async (key: string) => {
        if (key === 'mtn:quote-v2:locale-v1:explore-v6:reco-v4')
          throw new Error('safety unavailable');
        return null;
      }) as never);
      const res = makeRes();

      await mtnFeedController.getFeed(explore(), res as never);

      expect(res.statusCode).toBe(200);
      expect(res.sent).toBe(1);
      expect(engineRun).toHaveBeenCalledOnce();
    });
  });

  it('settles the build it leads with the page it built', async () => {
    const settle = vi.fn();
    anonCache.claimBuild.mockReturnValueOnce({ role: 'lead', settle });
    const res = makeRes();

    await mtnFeedController.getFeed(
      { query: { descriptor: 'for_you' }, user: undefined } as never,
      res as never,
    );

    expect(anonCache.claimBuild).toHaveBeenCalledWith('anon-key');
    expect(settle).toHaveBeenCalledWith(
      expect.objectContaining({ page: expect.objectContaining({ items: expect.any(Array) }) }),
    );
  });

  it('serves a page another request is already building, without running the engine', async () => {
    const shared = { items: [], slices: [], hasMore: false, totalCount: 0 };
    anonCache.claimBuild.mockReturnValueOnce({
      role: 'join',
      result: Promise.resolve({ page: shared, revisions: {} }),
    } as never);
    const res = makeRes();

    await mtnFeedController.getFeed(
      { query: { descriptor: 'for_you' }, user: undefined } as never,
      res as never,
    );

    expect(engineRun).not.toHaveBeenCalled();
    expect(anonCache.write).not.toHaveBeenCalled();
    expect(res.body).toEqual({ success: true, data: shared });
  });

  it('builds its own page when the build it joined had nothing to share', async () => {
    anonCache.claimBuild.mockReturnValueOnce({
      role: 'join',
      result: Promise.resolve(null),
    } as never);
    const res = makeRes();

    await mtnFeedController.getFeed(
      { query: { descriptor: 'for_you' }, user: undefined } as never,
      res as never,
    );

    expect(engineRun).toHaveBeenCalledOnce();
  });

  it('never reads or writes the anon cache for an authenticated viewer', async () => {
    const req = {
      accessToken: 'test-viewer-session',
      query: { descriptor: 'for_you' },
      user: { id: 'viewer1' },
    } as never;
    const res = makeRes();

    await mtnFeedController.getFeed(req, res as never);

    expect(anonCache.buildKey).not.toHaveBeenCalled();
    expect(anonCache.read).not.toHaveBeenCalled();
    expect(anonCache.write).not.toHaveBeenCalled();
    expect(engineRun).toHaveBeenCalledOnce();
  });
});
