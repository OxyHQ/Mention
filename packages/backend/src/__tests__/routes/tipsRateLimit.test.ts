import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

/**
 * Every tip write opens or reads something at Peable, so one account's rate is bounded. The store is the
 * in-memory stand-in `lanesRateLimit.test.ts` explains: the real one degrades open without Redis, so without
 * a stand-in this test could not fail against a route with no limiter at all.
 */

const { MemoryStore } = vi.hoisted(() => {
  const keyspace = new Map<string, number>();
  class MemoryStore {
    readonly prefix: string;
    constructor(options: { prefix?: string } = {}) {
      this.prefix = options.prefix ?? 'rate-limit:';
    }
    init(): void {}
    async increment(key: string) {
      const slot = `${this.prefix}${key}`;
      const next = (keyspace.get(slot) ?? 0) + 1;
      keyspace.set(slot, next);
      return { totalHits: next, resetTime: undefined };
    }
    async decrement(key: string) {
      const slot = `${this.prefix}${key}`;
      keyspace.set(slot, Math.max(0, (keyspace.get(slot) ?? 0) - 1));
    }
    async resetKey(key: string) {
      keyspace.delete(`${this.prefix}${key}`);
    }
  }
  return { MemoryStore };
});
vi.mock('../../middleware/rateLimitStore', () => ({ RedisStore: MemoryStore }));

import { createTipsRouter } from '../../routes/tips.routes';

const LIMIT = 20;
let counter = 0;

/** A tip service that must never be reached: these requests are refused before it, or are not tips. */
const service = new Proxy({} as Parameters<typeof createTipsRouter>[0], {
  get: () => async () => ({}),
});

function app(viewer: string) {
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => {
    const authed = req as typeof req & { user: { id: string }; accessToken: string };
    authed.user = { id: viewer };
    authed.accessToken = `bearer-${viewer}`;
    next();
  });
  server.use('/', createTipsRouter(service));
  return server;
}

describe('tip write rate limit', () => {
  it.each([
    ['POST', '/'],
    ['POST', '/settings/link'],
    ['POST', '/settings/sync'],
  ] as const)('bounds %s %s per account and leaves other accounts alone', async (_method, path) => {
    const busy = app(`busy-${(counter += 1)}`);
    let last = 0;
    for (let attempt = 0; attempt < LIMIT; attempt += 1) {
      last = (await request(busy).post(path).send({})).status;
      expect(last).not.toBe(429);
    }
    expect((await request(busy).post(path).send({})).status).toBe(429);
    expect(
      (
        await request(app(`calm-${(counter += 1)}`))
          .post(path)
          .send({})
      ).status,
    ).not.toBe(429);
  });

  it('does not slow the reads', async () => {
    const reader = app(`reader-${(counter += 1)}`);
    for (let attempt = 0; attempt < LIMIT + 5; attempt += 1) {
      expect((await request(reader).get('/settings')).status).not.toBe(429);
    }
  });
});
