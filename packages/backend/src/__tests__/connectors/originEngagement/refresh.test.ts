/**
 * The background reads of origin totals: how often, how many, and what makes a
 * server be left alone. Redis (the claim and the caches) is in memory here and
 * the providers are mocked; the queue is the real one.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  redis: true,
  claims: new Map<string, number>(),
  values: new Map<string, unknown>(),
  ttls: new Map<string, number>(),
  bluesky: vi.fn(),
  x: vi.fn(),
  activitypub: vi.fn(),
  emit: vi.fn(),
  counters: vi.fn(),
}));

vi.mock('../../../utils/redisLock', () => ({
  createRedisLock: () => ({
    tryAcquire: async (key: string, ttlMs: number) => {
      if (!state.redis) return { status: 'unavailable' };
      if (state.claims.has(key)) return { status: 'held' };
      state.claims.set(key, ttlMs);
      return { status: 'acquired', release: async () => undefined };
    },
  }),
}));
vi.mock('../../../utils/cache', () => ({
  createCache: () => ({
    has: async (key: string) => state.values.has(key),
    getMany: async (keys: string[]) => keys.map((key) => state.values.get(key)),
    set: async (key: string, value: unknown, options?: { ttlSeconds?: number }) => {
      state.values.set(key, value);
      if (options?.ttlSeconds) state.ttls.set(key, options.ttlSeconds);
    },
  }),
}));
vi.mock('../../../connectors/originEngagement/counts', () => ({
  BLUESKY_BATCH: 25,
  fetchBlueskyCounts: state.bluesky,
  fetchXCounts: state.x,
  fetchActivityPubCounts: state.activitypub,
}));
vi.mock('../../../db/posts/postRepository', () => ({ readPostCounters: state.counters }));
vi.mock('../../../services/engagement/postEngagementBroadcast', () => ({
  emitPostEngagement: state.emit,
  POST_ENGAGEMENT_EVENTS: { LIKED: 'post:liked' },
}));
vi.mock('../../../connectors/activitypub/mastodonPublicStatuses', () => ({
  retryAfterSeconds: (value: string | undefined) => Number(value ?? 900),
}));

import {
  HOST_BUDGET_PER_MINUTE,
  originRefreshIdle,
  requestOriginRefresh,
  resetOriginRefresh,
  type OriginRefreshJob,
} from '../../../connectors/originEngagement/refresh';
import { refreshIntervalMs } from '../../../connectors/originEngagement/store';

const NOW = Date.now();
const bluesky = (postId: string, live = false): OriginRefreshJob => ({
  postId,
  createdAt: NOW,
  live,
  target: { network: 'bluesky', uri: `at://${postId}`, host: 'bluesky' },
});
const remote = (postId: string, host = 'a.example'): OriginRefreshJob => ({
  postId,
  createdAt: NOW,
  live: false,
  target: { network: 'activitypub', uri: `https://${host}/${postId}`, host },
});
const snapshot = (postId: string) => state.values.get(`engagement:origin:v1:${postId}`);

async function drain(jobs: OriginRefreshJob[]): Promise<void> {
  requestOriginRefresh(jobs);
  // Workers start a macrotask later.
  await new Promise((resolve) => setImmediate(resolve));
  await originRefreshIdle();
}

beforeEach(async () => {
  await originRefreshIdle();
  resetOriginRefresh();
  state.redis = true;
  state.claims.clear();
  state.values.clear();
  state.ttls.clear();
  vi.clearAllMocks();
  state.bluesky.mockImplementation(async (uris: string[]) => ({
    kind: 'ok',
    counts: new Map(uris.map((uri) => [uri, { likes: 10 }])),
  }));
  state.activitypub.mockResolvedValue({ kind: 'ok', counts: { likes: 2 } });
  state.counters.mockResolvedValue({
    oxyUserId: 'author',
    likesCount: 1,
    boostsCount: 0,
    commentsCount: 0,
  });
});

describe('origin totals refresh', () => {
  it('reads Bluesky posts 25 to a request and stores what each has', async () => {
    await drain(Array.from({ length: 30 }, (_, index) => bluesky(`b${index}`)));
    expect(state.bluesky.mock.calls.map(([uris]) => uris.length)).toEqual([25, 5]);
    expect(snapshot('b29')).toMatchObject({ network: 'bluesky', likes: 10 });
  });

  it('reads a post once per interval, however many ask', async () => {
    await drain([bluesky('one')]);
    // Another process, or this one after it forgot the attempt.
    resetOriginRefresh();
    await drain([bluesky('one')]);
    expect(state.bluesky).toHaveBeenCalledTimes(1);
    expect(state.claims.get('engagement:origin:claim:v1:one')).toBe(refreshIntervalMs(NOW));
  });

  it('reads nothing without Redis', async () => {
    state.redis = false;
    await drain([bluesky('one'), remote('two')]);
    expect(state.bluesky).not.toHaveBeenCalled();
    expect(state.activitypub).not.toHaveBeenCalled();
  });

  it('keeps one server within its budget, and claims nothing it did not read', async () => {
    const budget = HOST_BUDGET_PER_MINUTE.activitypub;
    await drain(Array.from({ length: budget + 5 }, (_, index) => remote(`r${index}`)));
    expect(state.activitypub).toHaveBeenCalledTimes(budget);
    expect(state.claims.size).toBe(budget);
  });

  it('leaves a server that asked to be left alone, for as long as it asked', async () => {
    state.activitypub.mockResolvedValue({ kind: 'failed', status: 429, retryAfter: '300' });
    await drain([remote('one')]);
    await drain([remote('two')]);
    expect(state.activitypub).toHaveBeenCalledTimes(1);
    expect(state.ttls.get('engagement:origin:backoff:v1:a.example')).toBe(300);
    expect(state.claims.has('engagement:origin:claim:v1:two')).toBe(false);
  });

  it('does not blame the server for one missing post', async () => {
    state.activitypub.mockResolvedValueOnce({ kind: 'failed', status: 404 });
    await drain([remote('gone')]);
    await drain([remote('here')]);
    expect(snapshot('gone')).toBeUndefined();
    expect(snapshot('here')).toMatchObject({ likes: 2 });
  });

  it("tells an opened post's room, with the stored counters", async () => {
    await drain([bluesky('opened', true), bluesky('scrolled')]);
    expect(state.emit).toHaveBeenCalledTimes(1);
    expect(state.emit).toHaveBeenCalledWith({
      event: 'post:liked',
      postId: 'opened',
      authorOxyUserId: 'author',
      counts: { likes: 1, boosts: 0, replies: 0 },
    });
  });

  it('survives a provider that throws', async () => {
    state.activitypub.mockRejectedValueOnce(new Error('boom'));
    await drain([remote('bad', 'bad.example'), remote('good')]);
    expect(snapshot('good')).toMatchObject({ likes: 2 });
  });

  it('refreshes a young post sooner than an old one', () => {
    const day = 24 * 60 * 60 * 1000;
    expect(refreshIntervalMs(NOW, NOW)).toBeLessThan(refreshIntervalMs(NOW - 2 * day, NOW));
    expect(refreshIntervalMs(NOW - 30 * day, NOW)).toBe(day);
  });
});
