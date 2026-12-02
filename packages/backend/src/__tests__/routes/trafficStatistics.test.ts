/**
 * Anonymous traffic counters (#2371): `POST /statistics/events` and
 * `GET /statistics/traffic`, through the real handlers against real Postgres
 * rows, with an in-memory Redis standing in for the dedupe store.
 */

import type { Server } from 'node:http';
import express, { type NextFunction, type Response } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { getTableColumns, inArray } from 'drizzle-orm';
import type { OxyAuthRequest } from '@oxy.so/core/server';
import { PostVisibility } from '@mention/shared-types';

const redis = vi.hoisted(() => ({
  ready: true,
  store: new Map<string, string>(),
}));

vi.mock('../../utils/redis', () => ({
  getRedisClient: () => ({
    get isReady() {
      return redis.ready;
    },
    set: async (key: string, value: string, options?: { NX?: boolean }) => {
      if (options?.NX && redis.store.has(key)) return null;
      redis.store.set(key, value);
      return 'OK';
    },
    get: async (key: string) => redis.store.get(key) ?? null,
  }),
}));

const run = randomUUID();
const AUTHOR = `traffic-author-${run}`;
const OTHER_AUTHOR = `traffic-other-${run}`;
const FEDERATED = `traffic-remote-${run}`;
const VIEWER = `traffic-viewer-${run}`;

vi.mock('../../services/posts/postHydration/userSummaries', async (importActual) => ({
  ...(await importActual<object>()),
  resolveUserSummaries: async (ids: string[]) =>
    new Map(
      ids.map((id) => [
        id,
        {
          user:
            id === AUTHOR || id === OTHER_AUTHOR
              ? { id, username: id }
              : id === FEDERATED
                ? { id, username: id, isFederated: true }
                : { id, username: '' },
        },
      ]),
    ),
}));

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { postDailyLinkMetrics, profileDailyMetrics } from '../../db/schema/traffic';
import {
  getTrafficInsights,
  recordTrafficEventBatch,
} from '../../controllers/trafficStatistics.controller';
import { resetTrafficSaltCache } from '../../services/traffic/trafficEvents';
import { clearPostScope, postScope, seedPosts } from '../helpers/postFixtures';
import { useHttpTestServers } from '../helpers/httpTestServers';

const scope = postScope(`traffic-${run}`);
const app = express();
app.set('trust proxy', true);
app.use(express.json());
app.use((req: OxyAuthRequest, _res: Response, next: NextFunction) => {
  const user = req.header('x-test-user');
  if (user) req.user = { id: user };
  next();
});
app.post('/statistics/events', recordTrafficEventBatch);
app.get('/statistics/traffic', getTrafficInsights);

const listen = useHttpTestServers();
let server: Server;
let publicPost: string;
let privatePost: string;
let otherAuthorsPost: string;

function send(events: unknown[], as: { user?: string; ip?: string } = {}) {
  const req = request(server).post('/statistics/events').send({ events });
  if (as.user) req.set('x-test-user', as.user);
  if (as.ip) req.set('x-forwarded-for', as.ip);
  return req;
}

async function traffic(days?: number) {
  const res = await request(server)
    .get('/statistics/traffic')
    .query(days ? { days } : {})
    .set('x-test-user', AUTHOR);
  expect(res.status).toBe(200);
  return res.body;
}

beforeAll(async () => {
  await connectPostgres();
  server = await listen(app);
  [{ id: publicPost }, { id: privatePost }, { id: otherAuthorsPost }] = await seedPosts(scope, [
    { oxyUserId: AUTHOR },
    { oxyUserId: AUTHOR, visibility: PostVisibility.PRIVATE },
    { oxyUserId: OTHER_AUTHOR },
  ]);
});

beforeEach(async () => {
  redis.ready = true;
  redis.store.clear();
  resetTrafficSaltCache();
  await getDb()
    .delete(postDailyLinkMetrics)
    .where(inArray(postDailyLinkMetrics.postId, [publicPost, privatePost, otherAuthorsPost]));
  await getDb()
    .delete(profileDailyMetrics)
    .where(inArray(profileDailyMetrics.oxyUserId, [AUTHOR, OTHER_AUTHOR, FEDERATED]));
});

afterAll(async () => {
  await clearPostScope(scope);
  await closePostgres();
});

describe('POST /statistics/events', () => {
  it('counts once per viewer per target per day, and never the author themself', async () => {
    const click = { type: 'link_click', postId: publicPost };
    const visit = { type: 'profile_visit', profileId: AUTHOR, fromPostId: publicPost };
    expect((await send([click, visit], { ip: '203.0.113.7' })).status).toBe(202);
    await send([click, visit], { ip: '203.0.113.7' }); // same viewer, same day
    await send([click, visit], { user: VIEWER }); // another viewer
    await send([click, visit], { user: AUTHOR }); // the author: ignored

    const body = await traffic();
    expect(body.totals).toEqual({ profileVisits: 2, linkClicks: 2, profileVisitsFromPosts: 2 });
    expect(body.topPosts).toEqual([{ postId: publicPost, linkClicks: 2, profileVisits: 2 }]);
    expect(body.dailyProfileVisits).toHaveLength(30);
    expect(body.dailyProfileVisits.at(-1).visits).toBe(2);
  });

  it('ignores private posts, federated or unknown profiles, and a post that is not the profile’s', async () => {
    await send(
      [
        { type: 'link_click', postId: privatePost },
        { type: 'link_click', postId: 'no-such-post' },
        { type: 'profile_visit', profileId: FEDERATED },
        { type: 'profile_visit', profileId: `unknown-${run}` },
        { type: 'profile_visit', profileId: OTHER_AUTHOR, fromPostId: publicPost },
      ],
      { user: VIEWER },
    );
    const rows = await getDb()
      .select()
      .from(postDailyLinkMetrics)
      .where(inArray(postDailyLinkMetrics.postId, [privatePost, otherAuthorsPost]));
    expect(rows).toEqual([]);
    const visits = await getDb()
      .select()
      .from(profileDailyMetrics)
      .where(inArray(profileDailyMetrics.oxyUserId, [OTHER_AUTHOR, FEDERATED]));
    expect(visits.map((row) => [row.oxyUserId, row.visits])).toEqual([[OTHER_AUTHOR, 1]]);
  });

  it('counts nothing without Redis, and rejects a malformed batch', async () => {
    redis.ready = false;
    await send([{ type: 'profile_visit', profileId: AUTHOR }], { user: VIEWER });
    expect((await traffic()).totals.profileVisits).toBe(0);
    expect((await send([{ type: 'page_view' }])).status).toBe(400);
    expect((await send([])).status).toBe(400);
  });

  it('stores no viewer identity: counter columns only, and dedupe keys are opaque', async () => {
    expect(Object.keys(getTableColumns(profileDailyMetrics)).sort()).toEqual([
      'day',
      'oxyUserId',
      'visits',
    ]);
    expect(Object.keys(getTableColumns(postDailyLinkMetrics)).sort()).toEqual([
      'day',
      'linkClicks',
      'postId',
      'profileVisits',
    ]);
    await send([{ type: 'profile_visit', profileId: AUTHOR }], { ip: '198.51.100.23' });
    await send([{ type: 'profile_visit', profileId: AUTHOR }], { user: VIEWER });
    const keys = [...redis.store.keys()];
    expect(keys.filter((key) => key.startsWith('traffic:seen:'))).toHaveLength(2);
    for (const key of keys) {
      expect(key).not.toContain('198.51.100.23');
      expect(key).not.toContain(VIEWER);
      expect(key).not.toContain(AUTHOR);
    }
  });
});

describe('GET /statistics/traffic', () => {
  it('clamps the window to 1..400 days and refuses an anonymous caller', async () => {
    expect((await traffic(9999)).period.days).toBe(400);
    expect((await traffic(1)).dailyProfileVisits).toHaveLength(1);
    expect((await request(server).get('/statistics/traffic')).status).toBe(401);
  });
});
