import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Unit coverage for {@link anonFeedCache} — the fail-soft Redis cache for the
 * anonymous main-feed page.
 *
 * Redis is stubbed with a driveable mGet/get/setEx so key derivation, read hits/
 * misses, TTL, and the fail-soft error paths are exercised without a real
 * server. Only anonymous pages are ever cached; the controller gates that.
 */

const mocks = vi.hoisted(() => ({
  redisGet: vi.fn(),
  redisMGet: vi.fn(),
  revalidate: vi.fn(async (entry) => entry.page),
  redisSetEx: vi.fn(),
}));

vi.mock('../../services/feed/revalidateAnonymousFeed', () => ({
  revalidateAnonymousFeed: mocks.revalidate,
}));

vi.mock('../../utils/redis', () => ({
  getRedisClient: () => ({
    isReady: true,
    get: mocks.redisGet,
    mGet: mocks.redisMGet,
    setEx: mocks.redisSetEx,
  }),
}));

import { anonFeedCache } from '../../services/feed/anonFeedCache';
import {
  ANON_FEED_STALE_MARKER_KEY,
  markAnonymousFeedsStale,
} from '../../services/feed/anonFeedStaleMarker';
import { ANON_CONTINUATION_LIFETIME_MS } from '../../services/feed/anonFeedFreshness';
import { RANKED_SESSION_TTL_MS } from '../../mtn/feed/RankedFeedSession';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.redisMGet.mockResolvedValue([null, null]);
});

describe('anonFeedCache.buildKey', () => {
  it('is stable and independent of filter key order', () => {
    const a = anonFeedCache.buildKey({
      type: 'mixed',
      limit: 20,
      filters: { language: 'en', authors: 'x,y' },
    });
    const b = anonFeedCache.buildKey({
      type: 'mixed',
      limit: 20,
      filters: { authors: 'x,y', language: 'en' },
    });
    expect(a).toBe(b);
  });

  it('changes when the descriptor, sort, limit, cursor, or filters change', () => {
    const base = {
      type: 'mixed',
      sort: 'recent',
      limit: 20,
      cursor: 'c1',
      filters: { language: 'en' },
    };
    const key = anonFeedCache.buildKey(base);

    expect(key).not.toBe(anonFeedCache.buildKey({ ...base, type: 'posts' }));
    expect(key).not.toBe(anonFeedCache.buildKey({ ...base, sort: 'best' }));
    expect(key).not.toBe(anonFeedCache.buildKey({ ...base, limit: 40 }));
    expect(key).not.toBe(anonFeedCache.buildKey({ ...base, cursor: 'c2' }));
    expect(key).not.toBe(anonFeedCache.buildKey({ ...base, filters: { language: 'es' } }));
  });

  it('uses a stable "none" fingerprint when there are no filters', () => {
    const key = anonFeedCache.buildKey({ type: 'mixed', limit: 20 });
    expect(key).toContain(':none');
    expect(key.startsWith('anonfeed:v4:mixed:default:20:first:')).toBe(true);
  });

  it('isolates keyspaces by namespace so overlapping type names never collide', () => {
    const legacy = anonFeedCache.buildKey({ type: 'for_you', limit: 20 });
    const mtn = anonFeedCache.buildKey({ namespace: 'mtn', type: 'for_you', limit: 20 });

    expect(legacy).not.toBe(mtn);
    expect(legacy.startsWith('anonfeed:v4:for_you:')).toBe(true);
    expect(mtn.startsWith('anonfeed:v4:mtn:for_you:')).toBe(true);
  });
});

describe('anonFeedCache.read', () => {
  it('returns the revalidated page on a hit', async () => {
    const payload = { items: [{ id: 'p1' }], hasMore: false, totalCount: 1 };
    const entry = { page: payload, revisions: { p1: 'r1' }, unratedMaterialAllowed: true };
    mocks.redisMGet.mockResolvedValue([JSON.stringify({ cachedAt: Date.now(), entry }), null]);

    // The reader's proven country goes with the page: a shared page is re-checked against it.
    const result = await anonFeedCache.read('k', undefined, undefined, 'DE');
    expect(mocks.revalidate).toHaveBeenCalledWith(entry, undefined, 'DE');
    expect(result).toEqual({ freshness: 'fresh', page: payload });
  });

  it('reads and re-authorizes a page past the freshness window with one Redis command', async () => {
    const entry = { page: { items: [{ id: 'p1' }], hasMore: false, totalCount: 1 }, revisions: {} };
    mocks.redisMGet.mockResolvedValue([
      JSON.stringify({ cachedAt: Date.now() - 60_000, entry }),
      null,
    ]);

    expect(await anonFeedCache.read('k')).toEqual({ freshness: 'stale', page: entry.page });
    expect(mocks.redisMGet).toHaveBeenCalledExactlyOnceWith(['k', ANON_FEED_STALE_MARKER_KEY]);
    expect(mocks.redisGet).not.toHaveBeenCalled();
    expect(mocks.revalidate).toHaveBeenCalledTimes(1);
  });

  it('serves a stale page past the feed session lifetime without its expired continuation', async () => {
    const page = { items: [{ id: 'p1' }], hasMore: true, nextCursor: 'fs1:old', totalCount: 1 };
    const entry = { page, revisions: {} };

    mocks.redisMGet.mockResolvedValue([
      JSON.stringify({ cachedAt: Date.now() - ANON_CONTINUATION_LIFETIME_MS + 60_000, entry }),
      null,
    ]);
    expect(await anonFeedCache.read('k')).toEqual({ freshness: 'stale', page });

    mocks.redisMGet.mockResolvedValue([
      JSON.stringify({ cachedAt: Date.now() - ANON_CONTINUATION_LIFETIME_MS, entry }),
      null,
    ]);
    expect(await anonFeedCache.read('k')).toEqual({
      freshness: 'stale',
      page: { items: [{ id: 'p1' }], hasMore: false, totalCount: 1 },
    });
    expect(ANON_CONTINUATION_LIFETIME_MS).toBeLessThan(RANKED_SESSION_TTL_MS);
  });

  it('drops a young page’s continuation when asked to', async () => {
    const page = { items: [{ id: 'p1' }], hasMore: true, nextCursor: 'fs1:old', totalCount: 1 };
    mocks.redisGet.mockResolvedValue(
      JSON.stringify({ cachedAt: Date.now(), entry: { page, revisions: {} } }),
    );

    expect(await anonFeedCache.readStale('k', undefined, { withoutContinuation: true })).toEqual({
      items: [{ id: 'p1' }],
      hasMore: false,
      totalCount: 1,
    });
  });

  it('does not serve a page built before the stale mark as fresh, but keeps it as the stale page', async () => {
    const entry = { page: { items: [{ id: 'p1' }], hasMore: false, totalCount: 1 }, revisions: {} };
    const builtAt = Date.now() - 10_000;
    const stored = JSON.stringify({ cachedAt: builtAt, entry });
    mocks.redisMGet.mockResolvedValueOnce([stored, JSON.stringify(builtAt + 1)]);
    expect(await anonFeedCache.read('k')).toEqual({ freshness: 'stale', page: entry.page });

    mocks.redisMGet.mockResolvedValueOnce([stored, JSON.stringify(builtAt - 1)]);
    expect(await anonFeedCache.read('k')).toEqual({ freshness: 'fresh', page: entry.page });
  });

  it('returns null after one Redis command on a miss', async () => {
    expect(await anonFeedCache.read('k')).toBeNull();
    expect(mocks.redisMGet).toHaveBeenCalledExactlyOnceWith(['k', ANON_FEED_STALE_MARKER_KEY]);
    expect(mocks.redisGet).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it('returns null (fail-soft) when Redis throws', async () => {
    mocks.redisMGet.mockRejectedValueOnce(new Error('redis down'));
    expect(await anonFeedCache.read('k')).toBeNull();
  });

  it('rejects a stale page if current authorization fails', async () => {
    const entry = { page: { items: [], hasMore: false, totalCount: 0 }, revisions: {} };
    mocks.redisMGet.mockResolvedValueOnce([
      JSON.stringify({ cachedAt: Date.now() - 60_000, entry }),
      null,
    ]);
    mocks.revalidate.mockRejectedValueOnce(new Error('safety unavailable'));

    await expect(anonFeedCache.read('k')).rejects.toThrow('safety unavailable');
    expect(mocks.redisGet).not.toHaveBeenCalled();
  });

  it('coalesces overlapping refreshes and reads the new page on the next request', async () => {
    const stale = {
      page: { items: [{ id: 'old' }], hasMore: false, totalCount: 1 },
      revisions: {},
    };
    const fresh = { page: { items: [], hasMore: false, totalCount: 0 }, revisions: {} };
    const staleSnapshot = [JSON.stringify({ cachedAt: Date.now() - 60_000, entry: stale }), null];
    mocks.redisMGet
      .mockResolvedValueOnce(staleSnapshot)
      .mockResolvedValueOnce(staleSnapshot)
      .mockResolvedValueOnce([JSON.stringify({ cachedAt: Date.now(), entry: fresh }), null]);

    expect(await anonFeedCache.read('racing')).toEqual({ freshness: 'stale', page: stale.page });
    const lead = anonFeedCache.claimBuild('racing');
    expect(lead.role).toBe('lead');
    if (lead.role !== 'lead') throw new Error('Expected to lead the refresh');

    try {
      expect(await anonFeedCache.read('racing')).toEqual({ freshness: 'stale', page: stale.page });
      const join = anonFeedCache.claimBuild('racing');
      expect(join.role).toBe('join');
      if (join.role !== 'join') throw new Error('Expected to join the refresh');
      lead.settle(fresh);
      await expect(join.result).resolves.toEqual(fresh);

      expect(await anonFeedCache.read('racing')).toEqual({ freshness: 'fresh', page: fresh.page });
      expect(mocks.redisMGet).toHaveBeenCalledTimes(3);
      expect(mocks.redisGet).not.toHaveBeenCalled();
    } finally {
      lead.settle(null);
    }
  });
});

describe('degraded pages (an author Oxy could not resolve)', () => {
  const page = { items: [{ id: 'p1' }], hasMore: false, totalCount: 1 };
  const entry = { page, revisions: {} };

  it('are never served as fresh, only as the stale page of last resort', async () => {
    mocks.redisMGet.mockResolvedValueOnce([
      JSON.stringify({ cachedAt: Date.now(), entry, degraded: true }),
      null,
    ]);

    expect(await anonFeedCache.read('k')).toEqual({ freshness: 'stale', page });
  });

  it('are stored flagged, but never over a page that is already kept', async () => {
    mocks.redisGet.mockResolvedValueOnce(null);
    await anonFeedCache.write('k', entry, { degraded: true });
    expect(JSON.parse(mocks.redisSetEx.mock.calls[0][2]).degraded).toBe(true);

    mocks.redisSetEx.mockClear();
    mocks.redisGet.mockResolvedValueOnce(JSON.stringify({ cachedAt: Date.now(), entry }));
    await anonFeedCache.write('k', entry, { degraded: true });
    expect(mocks.redisSetEx).not.toHaveBeenCalled();
  });
});

describe('anonFeedCache.write', () => {
  it('persists the response with its build time, kept far longer than it is fresh', async () => {
    const payload = { page: { items: [], hasMore: false, totalCount: 0 }, revisions: {} };
    await anonFeedCache.write('k', payload);

    expect(mocks.redisSetEx).toHaveBeenCalledTimes(1);
    const [key, ttl, body] = mocks.redisSetEx.mock.calls[0];
    expect(key).toBe('k');
    expect(ttl).toBe(15 * 60);
    const stored = JSON.parse(body);
    expect(stored.entry).toEqual(payload);
    expect(Math.abs(stored.cachedAt - Date.now())).toBeLessThan(5_000);
  });

  it('keeps the page for the time it is given', async () => {
    const payload = { page: { items: [], hasMore: false, totalCount: 0 }, revisions: {} };
    await anonFeedCache.write('k', payload, { keepSeconds: 24 * 60 * 60 });

    expect(mocks.redisSetEx.mock.calls[0][1]).toBe(24 * 60 * 60);
  });

  it('does not throw (fail-soft) when Redis write fails', async () => {
    mocks.redisSetEx.mockRejectedValue(new Error('redis down'));
    await expect(
      anonFeedCache.write('k', {
        page: { items: [], hasMore: false, totalCount: 0 },
        revisions: {},
      }),
    ).resolves.toBeUndefined();
  });
});

describe('markAnonymousFeedsStale', () => {
  it('writes the mark the fresh read compares against, kept longer than any page is fresh', async () => {
    await markAnonymousFeedsStale();

    const [key, ttl, body] = mocks.redisSetEx.mock.calls[0];
    expect(key).toBe('anonfeed:v4:stale-before');
    expect(ttl).toBeGreaterThanOrEqual(5 * 60);
    expect(Math.abs(JSON.parse(body) - Date.now())).toBeLessThan(5_000);
  });
});
