import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useHttpTestServers } from '../helpers/httpTestServers';

/**
 * `GET /statistics/platform`: the NodeInfo aggregates behind authentication, read
 * from the same caches `/nodeinfo/2.0` serves. A stale user total stays marked
 * stale, an unmeasured half is null rather than zero, and nothing per-user leaks.
 */

const { cache } = vi.hoisted(() => ({
  cache: {
    statistics: vi.fn(),
    users: vi.fn(),
  },
}));

vi.mock('../../services/accounts/mentionPlusAccess', () => ({
  hasMentionPlus: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../services/federation/nodeinfoCache', () => ({
  nodeinfoStatisticsCached: cache.statistics,
  nodeinfoLocalUsersCached: cache.users,
}));

import statisticsRoutes from '../../routes/statistics.routes';

const STATS = {
  measuredAt: Date.parse('2026-12-02T01:00:00.000Z'),
  local: { posts: 900, comments: 300, total: 1200 },
  external: { posts: 5000, comments: 2000, total: 7000 },
  combined: { posts: 5900, comments: 2300, total: 8200 },
  externalActors: { count: 4000, exact: false },
};
const USERS = { total: 36, exact: true, computedAt: '2026-12-01T22:00:00.000Z', stale: true };

const listen = useHttpTestServers();
function buildApp(userId: string | null = 'viewer-1') {
  const app = express();
  app.use((req, _res, next) => {
    if (userId) (req as express.Request & { user?: { id: string } }).user = { id: userId };
    next();
  });
  app.use('/statistics', statisticsRoutes);
  return listen(app);
}

beforeEach(() => {
  cache.statistics.mockReset().mockResolvedValue(STATS);
  cache.users.mockReset().mockResolvedValue(USERS);
});

describe('GET /statistics/platform', () => {
  it('returns the local aggregates with the snapshot freshness, and nothing else', async () => {
    const res = await request(await buildApp()).get('/statistics/platform');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      localUsers: USERS,
      localPosts: 900,
      localComments: 300,
      measuredAt: '2026-12-02T01:00:00.000Z',
    });
  });

  it('answers null for a half that has no measurement, never zero', async () => {
    cache.users.mockRejectedValue(new Error('oxy unavailable'));
    const res = await request(await buildApp()).get('/statistics/platform');

    expect(res.status).toBe(200);
    expect(res.body.localUsers).toBeNull();
    expect(res.body.localPosts).toBe(900);
  });

  it('answers 503 when neither half is known', async () => {
    cache.statistics.mockRejectedValue(new Error('database unavailable'));
    cache.users.mockRejectedValue(new Error('oxy unavailable'));
    const res = await request(await buildApp()).get('/statistics/platform');

    expect(res.status).toBe(503);
  });

  it('refuses an unauthenticated caller', async () => {
    const res = await request(await buildApp(null)).get('/statistics/platform');

    expect(res.status).toBe(401);
    expect(cache.users).not.toHaveBeenCalled();
  });
});
