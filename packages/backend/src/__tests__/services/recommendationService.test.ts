import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadPrivacyState: vi.fn(),
  getRedisClient: vi.fn(),
  redisGet: vi.fn(),
  redisSet: vi.fn(),
  rank: vi.fn(),
  newest: vi.fn(),
  getMentionOxyClientId: vi.fn(),
  getContentCandidates: vi.fn(),
}));

vi.mock('../../mtn/UserPrivacyManager', () => ({
  UserPrivacyManager: { loadPrivacyState: mocks.loadPrivacyState },
}));

vi.mock('../../utils/redis', () => ({
  getRedisClient: mocks.getRedisClient,
}));

vi.mock('../../utils/oxyHelpers', () => ({
  getMentionOxyClientId: mocks.getMentionOxyClientId,
}));

// The OxyRankingClient default export is replaced; the service accepts an
// injected client via its constructor, but it also imports the default for the
// no-arg singleton path, so we mock the module to be safe.
vi.mock('../../services/feed/OxyRankingClient', () => ({
  oxyRankingClient: { rank: mocks.rank, newest: mocks.newest },
  OxyRankingClient: class {},
}));

// Content-affinity is injected via the constructor; mock the module so the
// imported singleton/class are inert.
vi.mock('../../services/feed/ContentAffinityService', () => ({
  contentAffinityService: { getContentCandidates: mocks.getContentCandidates },
  ContentAffinityService: class {},
}));

import {
  RecommendationService,
  buildBoostsFromCandidates,
  MAX_RECOMMENDATION_OFFSET,
  RecommendationsUnavailableError,
} from '../../services/feed/RecommendationService';
import { ForegroundRankingError } from '../../services/accounts/ForegroundOxyProfileClient';
import { decodeOffsetCursor, encodeOffsetCursor } from '../../utils/offsetCursor';
import { logger } from '../../utils/logger';

const rankingClient = { rank: mocks.rank, newest: mocks.newest };
const affinityService = { getContentCandidates: mocks.getContentCandidates };

function makeService() {
  // The constructor accepts the ranking client + affinity service; cast through
  // the mocked module shapes which expose the methods under test.
  return new RecommendationService(
    rankingClient as unknown as never,
    affinityService as unknown as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getMentionOxyClientId.mockReturnValue('app_1');
  // Redis not ready by default → cache disabled (miss + no write).
  mocks.getRedisClient.mockReturnValue({
    isReady: false,
    get: mocks.redisGet,
    set: mocks.redisSet,
  });
  mocks.rank.mockResolvedValue({ profiles: [], rawCount: 0 });
  // No content candidates by default → no boosts.
  mocks.getContentCandidates.mockResolvedValue([]);
  mocks.loadPrivacyState.mockResolvedValue({
    blockedUserIds: new Set(),
    mutedUserIds: new Set(),
    restrictedUserIds: new Set(),
    excludedUserIds: new Set(),
  });
});

describe('RecommendationService.resolveExcludeIds', () => {
  it('uses centralized Oxy-authoritative privacy state and always includes self', async () => {
    mocks.loadPrivacyState.mockResolvedValue({
      blockedUserIds: new Set(['b1', 'b2']),
      mutedUserIds: new Set(['m1', 'b1']),
      restrictedUserIds: new Set(['r1']),
      excludedUserIds: new Set(['b1', 'b2', 'm1', 'r1']),
    });
    const scopedOxyClient = { request: 'client' };

    const service = makeService();
    const ids = await service.resolveExcludeIds('self_1', scopedOxyClient as never);

    expect(new Set(ids)).toEqual(new Set(['self_1', 'b1', 'b2', 'm1', 'r1']));
    expect(mocks.loadPrivacyState).toHaveBeenCalledWith('self_1', {
      oxyClient: scopedOxyClient,
      includeRestricted: true,
    });
  });

  it('keeps self as the exclusion floor when no relation is available', async () => {
    const service = makeService();
    const ids = await service.resolveExcludeIds('self_1');
    expect(ids).toEqual(['self_1']);
  });
});

describe('RecommendationService.getRecommendations', () => {
  it('passes the resolved excludeIds + viewerId to the ranking client (authed path)', async () => {
    mocks.loadPrivacyState.mockResolvedValue({
      blockedUserIds: new Set(['b1']),
      mutedUserIds: new Set(),
      restrictedUserIds: new Set(),
      excludedUserIds: new Set(['b1']),
    });
    mocks.rank.mockResolvedValue({
      profiles: [
        {
          id: 'r1',
          name: { displayName: 'Rec One' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
      ],
      rawCount: 1,
    });

    const service = makeService();
    const scopedOxyClient = { request: 'client' };
    const result = await service.getRecommendations({
      viewerId: 'self_1',
      oxyClient: scopedOxyClient as never,
      limit: 5,
      excludeTypes: ['agent'],
    });

    expect(mocks.rank).toHaveBeenCalledTimes(1);
    const opts = mocks.rank.mock.calls[0][0];
    expect(opts.viewerId).toBe('self_1');
    expect(opts.limit).toBe(5);
    expect(opts.excludeTypes).toEqual(['agent']);
    expect(new Set(opts.excludeIds)).toEqual(new Set(['self_1', 'b1']));
    expect(mocks.loadPrivacyState).toHaveBeenCalledWith('self_1', {
      oxyClient: scopedOxyClient,
      includeRestricted: true,
    });
    // Hydrated DTO preserves canonical displayName.
    expect(result.recommendations[0].name.displayName).toBe('Rec One');
  });

  it('logged-out path: no excludeIds, viewerId undefined', async () => {
    const service = makeService();
    await service.getRecommendations({ limit: 10 });

    expect(mocks.loadPrivacyState).not.toHaveBeenCalled();
    const opts = mocks.rank.mock.calls[0][0];
    expect(opts.viewerId).toBeUndefined();
    expect(opts.excludeIds).toBeUndefined();
  });

  it('caps the limit at MAX and defaults when omitted', async () => {
    const service = makeService();
    await service.getRecommendations({ limit: 9999 });
    expect(mocks.rank.mock.calls[0][0].limit).toBe(50);

    mocks.rank.mockClear();
    await service.getRecommendations({});
    expect(mocks.rank.mock.calls[0][0].limit).toBe(20);
  });

  it('returns a cached page WITHOUT calling the ranking client (cache hit)', async () => {
    const cachedResult = {
      recommendations: [
        {
          id: 'cached',
          name: { displayName: 'Cached' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
      ],
      nextCursor: 'Y3Vyc29y',
      nextOffset: 10,
      hasMore: true,
    };
    mocks.redisGet.mockResolvedValue(JSON.stringify(cachedResult));
    mocks.getRedisClient.mockReturnValue({
      isReady: true,
      get: mocks.redisGet,
      set: mocks.redisSet,
    });

    const service = makeService();
    const result = await service.getRecommendations({ limit: 10 });

    // The cache hit returns the FULL result (pagination metadata included).
    expect(result).toEqual(cachedResult);
    expect(mocks.rank).not.toHaveBeenCalled();
  });

  it('bypasses personalized cache and filters a fresh authorized page against current privacy', async () => {
    mocks.loadPrivacyState.mockResolvedValue({
      blockedUserIds: new Set(['blocked-now']),
      mutedUserIds: new Set(['muted-now']),
      restrictedUserIds: new Set(['restricted-now']),
      excludedUserIds: new Set(['blocked-now', 'muted-now', 'restricted-now']),
    });
    const cachedResult = {
      recommendations: [
        {
          id: 'self_1',
          name: { displayName: 'Self' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
        {
          id: 'blocked-now',
          name: { displayName: 'Blocked' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
        {
          id: 'muted-now',
          name: { displayName: 'Muted' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
        {
          id: 'restricted-now',
          name: { displayName: 'Restricted' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
        {
          id: 'safe',
          name: { displayName: 'Safe' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
      ],
      nextCursor: encodeOffsetCursor({ offset: 10 }),
      nextOffset: 10,
      hasMore: true,
    };
    mocks.redisGet.mockResolvedValue(JSON.stringify(cachedResult));
    mocks.getRedisClient.mockReturnValue({
      isReady: true,
      get: mocks.redisGet,
      set: mocks.redisSet,
    });
    mocks.rank.mockResolvedValue({ profiles: cachedResult.recommendations, rawCount: 10 });

    const service = makeService();
    const result = await service.getRecommendations({
      viewerId: 'self_1',
      oxyClient: { request: 'client' } as never,
      limit: 10,
    });

    expect(result.recommendations.map((profile) => profile.id)).toEqual(['safe']);
    // Filtering must not strand pagination behind a page whose stale entries
    // were removed.
    expect(result.nextCursor).toBe(cachedResult.nextCursor);
    expect(result.nextOffset).toBe(cachedResult.nextOffset);
    expect(result.hasMore).toBe(true);
    expect(mocks.loadPrivacyState).toHaveBeenCalledTimes(1);
    expect(mocks.rank).toHaveBeenCalledTimes(1);
    expect(mocks.redisGet).not.toHaveBeenCalled();
    expect(mocks.redisSet).not.toHaveBeenCalled();
  });

  it('does not return a cached page when current privacy exclusions cannot be resolved', async () => {
    mocks.loadPrivacyState.mockRejectedValue(new Error('privacy unavailable'));
    mocks.redisGet.mockResolvedValue(
      JSON.stringify({
        recommendations: [
          {
            id: 'stale',
            name: { displayName: 'Stale' },
            mutualCount: 0,
            verified: false,
            isFederated: false,
            isAgent: false,
            isAutomated: false,
            _count: { followers: 0, following: 0 },
          },
        ],
        nextCursor: null,
        nextOffset: null,
        hasMore: false,
      }),
    );
    mocks.getRedisClient.mockReturnValue({
      isReady: true,
      get: mocks.redisGet,
      set: mocks.redisSet,
    });

    const service = makeService();

    await expect(
      service.getRecommendations({
        viewerId: 'self_1',
        oxyClient: { request: 'client' } as never,
        limit: 10,
      }),
    ).rejects.toThrow('privacy unavailable');
    expect(mocks.rank).not.toHaveBeenCalled();
  });

  it('defensively filters excluded profiles returned by the ranking service', async () => {
    mocks.loadPrivacyState.mockResolvedValue({
      blockedUserIds: new Set(['blocked']),
      mutedUserIds: new Set(),
      restrictedUserIds: new Set(),
      excludedUserIds: new Set(['blocked']),
    });
    mocks.rank.mockResolvedValue({
      profiles: [
        {
          id: 'self_1',
          name: { displayName: 'Self' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
        {
          id: 'blocked',
          name: { displayName: 'Blocked' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
        {
          id: 'safe',
          name: { displayName: 'Safe' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
      ],
      rawCount: 3,
    });

    const service = makeService();
    const result = await service.getRecommendations({
      viewerId: 'self_1',
      oxyClient: { request: 'client' } as never,
      limit: 10,
    });

    expect(result.recommendations.map((profile) => profile.id)).toEqual(['safe']);
  });

  it('writes the full result (with pagination metadata) to cache on a miss', async () => {
    mocks.redisGet.mockResolvedValue(null);
    mocks.redisSet.mockResolvedValue('OK');
    mocks.getRedisClient.mockReturnValue({
      isReady: true,
      get: mocks.redisGet,
      set: mocks.redisSet,
    });
    mocks.rank.mockResolvedValue({
      profiles: [
        {
          id: 'r1',
          name: { displayName: 'R1' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
      ],
      rawCount: 1,
    });

    const service = makeService();
    await service.getRecommendations({ limit: 10 });

    expect(mocks.redisSet).toHaveBeenCalledTimes(1);
    const [key, value, options] = mocks.redisSet.mock.calls[0];
    expect(typeof key).toBe('string');
    const cached = JSON.parse(value);
    expect(cached.recommendations[0].id).toBe('r1');
    expect(cached).toHaveProperty('hasMore');
    expect(options).toHaveProperty('EX');
  });

  it('throws instead of passing a ranking failure off as an empty page', async () => {
    mocks.rank.mockRejectedValue(new Error('oxy down'));

    const service = makeService();
    await expect(
      service.getRecommendations({ viewerId: 'self_1', limit: 10 }),
    ).rejects.toBeInstanceOf(RecommendationsUnavailableError);
    expect(mocks.redisSet).not.toHaveBeenCalled();
  });

  it('warns, not errors, when Oxy times out (the 503 is the designed degradation)', async () => {
    // The SDK's own timeout error shape.
    mocks.rank.mockRejectedValue(
      Object.assign(new Error('Request timed out after 5000ms'), {
        status: 0,
        code: 'TIMEOUT',
        timeout: true,
      }),
    );

    await expect(makeService().getRecommendations({ limit: 10 })).rejects.toBeInstanceOf(
      RecommendationsUnavailableError,
    );
    expect(logger.warn).toHaveBeenCalledWith('[RecommendationService] ranking failed', {
      reason: 'Request timed out after 5000ms',
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('warns when the foreground lane fails on an Oxy 5xx', async () => {
    mocks.rank.mockRejectedValue(
      new ForegroundRankingError('FOREGROUND_PROFILE_READ_REFUSED', {
        stage: 'invoke',
        status: 503,
      }),
    );

    await expect(
      makeService().getRecommendations({ viewerId: 'self_1', limit: 10 }),
    ).rejects.toBeInstanceOf(RecommendationsUnavailableError);
    expect(logger.warn).toHaveBeenCalledWith('[RecommendationService] ranking failed', {
      reason: 'FOREGROUND_PROFILE_READ_REFUSED',
      stage: 'invoke',
      status: 503,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('still errors when Oxy refuses the request or the failure is our own', async () => {
    mocks.rank.mockRejectedValueOnce(
      new ForegroundRankingError('FOREGROUND_TICKET_REFUSED', {
        stage: 'ticket',
        code: 'claims_mismatch',
      }),
    );
    mocks.rank.mockRejectedValueOnce(Object.assign(new Error('Bad Request'), { status: 400 }));
    mocks.rank.mockRejectedValueOnce(new TypeError('items is not iterable'));

    const service = makeService();
    for (let i = 0; i < 3; i++) {
      await expect(
        service.getRecommendations({ viewerId: 'self_1', limit: 10 }),
      ).rejects.toBeInstanceOf(RecommendationsUnavailableError);
    }
    expect(logger.error).toHaveBeenCalledTimes(3);
    expect(logger.warn).not.toHaveBeenCalledWith(
      '[RecommendationService] ranking failed',
      expect.anything(),
    );
  });
});

describe('RecommendationService pagination', () => {
  /** Build N minimal ranked profiles. */
  function profiles(n: number) {
    return Array.from({ length: n }, (_unused, i) => ({
      id: `r${i}`,
      name: { displayName: `R${i}` },
      mutualCount: 0,
      verified: false,
      isFederated: false,
      isAgent: false,
      isAutomated: false,
      _count: { followers: 0, following: 0 },
    }));
  }

  it('threads the requested offset through to the ranking client', async () => {
    const service = makeService();
    await service.getRecommendations({ viewerId: 'self_1', limit: 10, offset: 30 });
    expect(mocks.rank.mock.calls[0][0].offset).toBe(30);
  });

  it('clamps a negative/invalid offset to 0', async () => {
    const service = makeService();
    await service.getRecommendations({ limit: 10, offset: -5 });
    expect(mocks.rank.mock.calls[0][0].offset).toBe(0);
  });

  it('caps the offset at MAX_RECOMMENDATION_OFFSET', async () => {
    const service = makeService();
    await service.getRecommendations({ limit: 10, offset: 999999 });
    expect(mocks.rank.mock.calls[0][0].offset).toBe(MAX_RECOMMENDATION_OFFSET);
  });

  it('reports hasMore + nextOffset/nextCursor when a FULL page comes back', async () => {
    mocks.rank.mockResolvedValue({ profiles: profiles(10), rawCount: 10 });

    const service = makeService();
    const result = await service.getRecommendations({ viewerId: 'self_1', limit: 10, offset: 20 });

    expect(result.hasMore).toBe(true);
    expect(result.nextOffset).toBe(30); // offset (20) + rawCount (10)
    expect(result.nextCursor).toBe(encodeOffsetCursor({ offset: 30 }));
    // A round-trip through the cursor yields the same next offset.
    expect(decodeOffsetCursor(result.nextCursor as string)?.offset).toBe(30);
  });

  it('advances the cursor by the RAW upstream count, not the mapped length', async () => {
    // Upstream returned a full page of 10 but Mention only kept 8 (2 dropped).
    mocks.rank.mockResolvedValue({ profiles: profiles(8), rawCount: 10 });

    const service = makeService();
    const result = await service.getRecommendations({ limit: 10, offset: 0 });

    expect(result.recommendations).toHaveLength(8);
    expect(result.hasMore).toBe(true);
    expect(result.nextOffset).toBe(10); // advanced by rawCount, not by 8
  });

  it('reports the end of the list (no next page) on a SHORT page', async () => {
    mocks.rank.mockResolvedValue({ profiles: profiles(4), rawCount: 4 });

    const service = makeService();
    const result = await service.getRecommendations({ limit: 10, offset: 0 });

    expect(result.hasMore).toBe(false);
    expect(result.nextOffset).toBeNull();
    expect(result.nextCursor).toBeNull();
  });

  it('stops paging once the next offset would exceed the cap', async () => {
    // A full page whose next offset (990 + 20) overshoots the cap (1000).
    mocks.rank.mockResolvedValue({ profiles: profiles(20), rawCount: 20 });

    const service = makeService();
    const result = await service.getRecommendations({ limit: 20, offset: 990 });

    expect(result.hasMore).toBe(false);
    expect(result.nextOffset).toBeNull();
  });

  it('keys anonymous cache per offset so pages never collide', async () => {
    mocks.redisSet.mockResolvedValue('OK');
    mocks.redisGet.mockResolvedValue(null);
    mocks.getRedisClient.mockReturnValue({
      isReady: true,
      get: mocks.redisGet,
      set: mocks.redisSet,
    });
    mocks.rank.mockResolvedValue({ profiles: profiles(10), rawCount: 10 });

    const service = makeService();
    await service.getRecommendations({ limit: 10, offset: 0 });
    await service.getRecommendations({ limit: 10, offset: 10 });

    const key0 = mocks.redisSet.mock.calls[0][0];
    const key1 = mocks.redisSet.mock.calls[1][0];
    expect(key0).not.toBe(key1);
    expect(key0).toContain(':o:0:');
    expect(key1).toContain(':o:10:');
  });
});

describe('RecommendationService.getNewest', () => {
  it('pages Oxy newest-first and removes the viewer and whom they exclude', async () => {
    mocks.loadPrivacyState.mockResolvedValue({
      blockedUserIds: new Set(['blocked']),
      mutedUserIds: new Set(),
      restrictedUserIds: new Set(),
      excludedUserIds: new Set(['blocked']),
    });
    const profile = (id: string) => ({
      id,
      name: { displayName: id },
      mutualCount: 0,
      verified: false,
      isFederated: false,
      isAgent: false,
      isAutomated: false,
      _count: { followers: 0, following: 0 },
    });
    mocks.newest.mockResolvedValue({
      profiles: [profile('new'), profile('blocked'), profile('self_1')],
      rawCount: 3,
    });

    const result = await makeService().getNewest({ viewerId: 'self_1', limit: 3, offset: 6 });

    expect(mocks.newest).toHaveBeenCalledWith({ limit: 3, offset: 6 });
    expect(result.recommendations.map((p) => p.id)).toEqual(['new']);
    expect(result.nextOffset).toBe(9);
  });
});

describe('RecommendationService content-affinity boosts', () => {
  it('passes computed content candidates to the ranking client as boosts', async () => {
    mocks.getContentCandidates.mockResolvedValue([
      { userId: 'top', weight: 10, reasons: ['engagement'] },
      { userId: 'mid', weight: 5, reasons: ['engagement'] },
      { userId: 'low', weight: 1, reasons: ['hashtag'] },
    ]);

    const service = makeService();
    const scopedOxyClient = { request: 'client' };
    await service.getRecommendations({
      viewerId: 'self_1',
      oxyClient: scopedOxyClient as never,
      limit: 10,
    });

    expect(mocks.getContentCandidates).toHaveBeenCalledWith('self_1', {
      oxyClient: scopedOxyClient,
      privacy: { viewerId: 'self_1', excludedIds: ['self_1'] },
    });
    const opts = mocks.rank.mock.calls[0][0];
    expect(Array.isArray(opts.boosts)).toBe(true);
    expect(opts.boosts.length).toBeGreaterThan(0);
    // Every boosted id came from the candidate list, and the highest-affinity
    // author landed in the strongest tier.
    const allReposted = opts.boosts.flatMap((b: { userIds: string[] }) => b.userIds);
    expect(new Set(allReposted)).toEqual(new Set(['top', 'mid', 'low']));
    const strongest = [...opts.boosts].sort(
      (a: { weight: number }, b: { weight: number }) => b.weight - a.weight,
    )[0];
    expect(strongest.userIds).toContain('top');
    for (const repost of opts.boosts) {
      expect(repost.reason).toBe('content-affinity');
    }
  });

  it('omits boosts when there are no content candidates', async () => {
    mocks.getContentCandidates.mockResolvedValue([]);

    const service = makeService();
    await service.getRecommendations({ viewerId: 'self_1', limit: 10 });

    expect(mocks.rank.mock.calls[0][0].boosts).toBeUndefined();
  });

  it('does NOT compute content boosts for logged-out viewers', async () => {
    const service = makeService();
    await service.getRecommendations({ limit: 10 });

    expect(mocks.getContentCandidates).not.toHaveBeenCalled();
    expect(mocks.rank.mock.calls[0][0].boosts).toBeUndefined();
  });

  it('soft-fails to empty boosts (and still returns recs) when affinity throws', async () => {
    mocks.getContentCandidates.mockRejectedValue(new Error('affinity down'));
    mocks.rank.mockResolvedValue({
      profiles: [
        {
          id: 'r1',
          name: { displayName: 'R1' },
          mutualCount: 0,
          verified: false,
          isFederated: false,
          isAgent: false,
          isAutomated: false,
          _count: { followers: 0, following: 0 },
        },
      ],
      rawCount: 1,
    });

    const service = makeService();
    const result = await service.getRecommendations({ viewerId: 'self_1', limit: 10 });

    // Ranking still happened, with no boosts asserted.
    expect(mocks.rank).toHaveBeenCalledTimes(1);
    expect(mocks.rank.mock.calls[0][0].boosts).toBeUndefined();
    expect(result.recommendations[0].id).toBe('r1');
  });
});

describe('buildBoostsFromCandidates', () => {
  it('returns [] for no candidates', () => {
    expect(buildBoostsFromCandidates([])).toEqual([]);
  });

  it('collapses a single-weight candidate set into one top-tier boost', () => {
    const reposts = buildBoostsFromCandidates([
      { userId: 'a', weight: 4, reasons: [] },
      { userId: 'b', weight: 4, reasons: [] },
    ]);
    expect(reposts).toHaveLength(1);
    expect(new Set(reposts[0].userIds)).toEqual(new Set(['a', 'b']));
    expect(reposts[0].weight).toBe(3);
  });

  it('splits candidates into descending weight tiers (strongest first)', () => {
    const reposts = buildBoostsFromCandidates([
      { userId: 'hi', weight: 30, reasons: [] },
      { userId: 'mid', weight: 15, reasons: [] },
      { userId: 'lo', weight: 1, reasons: [] },
    ]);
    // Strongest tier first, weights strictly descending, all ids present once.
    expect(reposts[0].weight).toBeGreaterThanOrEqual(reposts[reposts.length - 1].weight);
    expect(reposts[0].userIds).toContain('hi');
    const allIds = reposts.flatMap((b) => b.userIds);
    expect(new Set(allIds)).toEqual(new Set(['hi', 'mid', 'lo']));
    // Never emits a weight above the max tier.
    for (const b of reposts) {
      expect(b.weight).toBeLessThanOrEqual(3);
      expect(b.weight).toBeGreaterThanOrEqual(1);
    }
  });
});

it('topic suggestions never pad with unrelated popular profiles', async () => {
  const service = makeService();
  const input = { viewerId: 'viewer', topic: 'science', limit: 3 };
  expect((await service.getRecommendations(input)).recommendations).toEqual([]);
  expect(mocks.rank).not.toHaveBeenCalled();
  mocks.getContentCandidates.mockResolvedValue([
    { userId: 'match', weight: 1, reasons: ['topic'] },
  ]);
  mocks.rank.mockResolvedValue({ profiles: [{ id: 'other' }, { id: 'match' }], rawCount: 2 });
  expect((await service.getRecommendations(input)).recommendations).toEqual([{ id: 'match' }]);
  expect(mocks.getContentCandidates).toHaveBeenCalledWith(
    'viewer',
    expect.objectContaining({
      topic: 'science',
      privacy: { viewerId: 'viewer', excludedIds: ['viewer'] },
    }),
  );
});

it('ranks relevant specialists before a generic popular account only among eligible authors', async () => {
  const service = makeService();
  const authors = [
    'company',
    'professor',
    'reporter',
    'developer',
    'athlete',
    'executive',
    'press',
  ];
  mocks.getContentCandidates.mockResolvedValue(
    authors.map((userId) => ({ userId, weight: 1.6, reasons: ['topic'] })),
  );
  const bios = [
    'We protect websites',
    'Professor of physics',
    'Periodista y corresponsal',
    'Software engineer',
    'Baloncesto profesional, atleta',
    'CEO and founder',
    'Daily newspaper',
  ];
  mocks.rank.mockResolvedValue({
    profiles: [
      { id: 'outside', description: 'Professor of physics' },
      ...authors.map((id, i) => ({ id, description: bios[i] })),
    ],
    rawCount: 8,
  });
  const first = async (topic: string, limit = 1) =>
    (await service.getRecommendations({ viewerId: 'viewer', topic, limit })).recommendations.map(
      (p) => p.id,
    );
  expect(await first('science')).toEqual(['professor']);
  expect(await first('journalism')).toEqual(['reporter']);
  expect(await first('news')).toEqual(['press']);
  expect(await first('tech', 2)).toEqual(['developer', 'executive']);
  expect(await first('sports')).toEqual(['athlete']);
});

it('requires profile corroboration for related topics and uses bounded reputation on ties', async () => {
  const service = makeService();
  mocks.getContentCandidates.mockResolvedValue(
    ['casual', 'one', 'two'].map((userId) => ({ userId, weight: 1.6, reasons: ['related'] })),
  );
  mocks.rank.mockResolvedValue({
    profiles: [
      { id: 'casual', description: 'Coffee', verified: true },
      { id: 'one', description: 'Journalist' },
      { id: 'two', description: 'Journalist', trustTier: 'high_trust' },
    ],
    rawCount: 3,
  });
  const result = await service.getRecommendations({
    viewerId: 'viewer',
    topic: 'journalism',
    limit: 3,
  });
  expect(result.recommendations.map((p) => p.id)).toEqual(['two', 'one']);
});
