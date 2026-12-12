import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

/**
 * The signed-out first-page gate as the public API mounts it: ahead of every list router, so a
 * signed-out cursor never reaches a handler, whichever list it names.
 */

vi.mock('../../middleware/rateLimitStore', () => ({
  RedisStore: class {
    init(): void {}
    async increment(): Promise<{ totalHits: number; resetTime: undefined }> {
      return { totalHits: 1, resetTime: undefined };
    }
    async decrement(): Promise<void> {}
    async resetKey(): Promise<void> {}
    async get(): Promise<undefined> {
      return undefined;
    }
  },
}));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: vi.fn(() => ({})),
  createScopedOxyClient: vi.fn(() => ({})),
}));

import { createAppRoutes } from '../../appRoutes';

const noop: RequestHandler = (_req, _res, next) => next();
const routes = createAppRoutes({
  oxy: { middleware: { auth: () => noop } } as unknown as Parameters<
    typeof createAppRoutes
  >[0]['oxy'],
  // Nobody signed in.
  optionalAuth: noop,
});
const app = express();
app.use('/', routes.publicApi);

describe('the public API signed out', () => {
  it.each([
    '/feed/mtn?descriptor=for_you&cursor=c2',
    '/feed/mtn?descriptor=author%7Cu1%7Cposts&cursor=c2',
    '/feed/mtn?descriptor=videos&cursor=c2',
    '/feed/replies/p1?cursor=c2',
    '/feed/quotes/p1?cursor=c2',
    '/profile/connections/u1/followers?cursor=c2',
    '/search/overview?q=mention&offset=20',
    '/search/lists?q=mention&offset=20',
    '/hashtags/search?query=a&offset=20',
    '/trending/history?page=2',
    '/topics?offset=20',
    '/feeds?offset=20',
    '/feeds/marketplace?page=2',
    '/recommendations?cursor=o%3A20',
    '/starter-packs?page=2',
    '/posts/hashtag/mention?cursor=c2',
  ])('answers %s with 401 signInRequired', async (path) => {
    const res = await request(app).get(path).expect(401);
    expect(res.body.error).toBe('signInRequired');
  });
});
