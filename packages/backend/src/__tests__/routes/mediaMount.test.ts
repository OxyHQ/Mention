import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What bounds `/media` as it is mounted: the router's own ceiling, ahead of the
 * optional authentication, and each route's budget behind it. A ceiling meant
 * for another surface, mounted here, silently becomes the budget of every image
 * and video on a page.
 */

const hits = vi.hoisted(() => new Map<string, number>());
vi.mock('../../middleware/rateLimitStore', () => ({
  RedisStore: class {
    prefix: string;
    constructor(options: { prefix?: string } = {}) {
      this.prefix = options.prefix ?? '';
    }
    init(): void {}
    async increment(key: string): Promise<{ totalHits: number; resetTime: undefined }> {
      const totalHits = (hits.get(this.prefix + key) ?? 0) + 1;
      hits.set(this.prefix + key, totalHits);
      return { totalHits, resetTime: undefined };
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
  optionalAuth: noop,
});
const app = express();
app.use('/media', routes.media);

beforeEach(() => hits.clear());

describe('the /media mount', () => {
  it('does not hold media to the post write budget', async () => {
    const statuses = new Set<number>();
    for (let i = 0; i < 80; i++) statuses.add((await request(app).get('/media/proxy')).status);

    // Missing `url`: answered by the route every time, never by a limiter.
    expect([...statuses]).toEqual([400]);
    expect([...hits.keys()].some((key) => key.startsWith('rate-limit:post-write:'))).toBe(false);
  });

  it('keeps a ceiling above the budgets of its routes', async () => {
    const response = await request(app).get('/media/no-such-route');

    expect(response.headers['ratelimit-limit']).toBe('3000');
  });

  it('leaves the proxy its own budget', async () => {
    const response = await request(app).get('/media/proxy');

    expect(response.headers['ratelimit-limit']).toBe('240');
  });
});
