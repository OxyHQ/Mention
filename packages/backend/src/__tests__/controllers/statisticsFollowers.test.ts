/**
 * `GET /statistics/followers` — the reader's daily follower history, against
 * real rows. Oxy is the one thing mocked: it supplies the live count.
 */

import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';

const mocks = vi.hoisted(() => ({ resolveUserSummaries: vi.fn() }));

vi.mock('../../services/posts/PostHydrationService', () => ({
  resolveUserSummaries: mocks.resolveUserSummaries,
  postHydrationService: { hydratePosts: vi.fn(async (rows: object[]) => rows) },
}));

vi.mock('../../utils/inference', () => ({
  inferenceChat: vi.fn(),
  isInferenceEnabled: () => false,
}));

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { federatedFollows } from '../../db/schema/federation';
import { accountFollowerDaily } from '../../db/schema/followerHistory';
import { getFollowerChanges } from '../../controllers/statistics.controller';
import { shiftDay, utcDay } from '../../services/accounts/followerHistory';

const VIEWER = `oxy-followers-viewer-${randomUUID()}`;

function buildApp(userId: string | null): express.Express {
  const app = express();
  app.use((req, _res, next) => {
    if (userId) Object.defineProperty(req, 'user', { value: { id: userId }, writable: true });
    next();
  });
  app.get('/statistics/followers', getFollowerChanges);
  return app;
}

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  await getDb().delete(accountFollowerDaily).where(eq(accountFollowerDaily.oxyUserId, VIEWER));
  await getDb().delete(federatedFollows).where(eq(federatedFollows.localUserId, VIEWER));
  vi.clearAllMocks();
});

afterAll(async () => {
  await closePostgres();
});

describe('GET /statistics/followers', () => {
  it('answers with the live count and the stored days only, recording today', async () => {
    const today = utcDay(new Date());
    const threeDaysAgo = shiftDay(today, -3);
    await getDb()
      .insert(accountFollowerDaily)
      .values({ oxyUserId: VIEWER, day: threeDaysAgo, followers: 40 });
    await getDb()
      .insert(federatedFollows)
      .values({
        localUserId: VIEWER,
        remoteActorUri: `https://remote.example/users/${randomUUID()}`,
        direction: 'inbound',
        status: 'accepted',
      });
    mocks.resolveUserSummaries.mockResolvedValue(
      new Map([[VIEWER, { user: { id: VIEWER }, followerCount: 42, followingCount: 7 }]]),
    );

    const res = await request(buildApp(VIEWER)).get('/statistics/followers?days=7');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      period: { startDate: shiftDay(today, -6), endDate: today, days: 7 },
      currentFollowers: 42,
      currentFollowing: 7,
      history: { available: true, since: threeDaysAgo },
      series: [
        { date: threeDaysAgo, followers: 40, change: null, source: 'sample' },
        { date: today, followers: 42, change: null, source: 'sample' },
      ],
      netChange: 2,
      remoteFollowersGained: 1,
    });
  });

  it('refuses an anonymous caller', async () => {
    const res = await request(buildApp(null)).get('/statistics/followers');
    expect(res.status).toBe(401);
  });
});
