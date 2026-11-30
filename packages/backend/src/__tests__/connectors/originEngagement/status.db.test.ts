/**
 * The public status: what an operator with only the API can read of the totals.
 * The tally goes through a Redis that keeps hashes in memory; the table size is
 * the real catalog's.
 */

import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  hashes: new Map<string, Map<string, number>>(),
  ttls: new Map<string, string>(),
  ready: true,
}));

vi.mock('../../../utils/redis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../utils/redis')>()),
  getRedisClient: () => ({
    get isReady() {
      return state.ready;
    },
    eval: async (
      script: string,
      { keys, arguments: args }: { keys: string[]; arguments: string[] },
    ) => {
      if (script.includes('hincrby')) {
        const hash = state.hashes.get(keys[0]) ?? new Map<string, number>();
        for (let index = 1; index < args.length; index += 2) {
          hash.set(args[index], (hash.get(args[index]) ?? 0) + Number(args[index + 1]));
        }
        state.hashes.set(keys[0], hash);
        state.ttls.set(keys[0], args[0]);
        return 1;
      }
      return keys.map((key) =>
        [...(state.hashes.get(key) ?? [])].flatMap(([field, count]) => [field, String(count)]),
      );
    },
  }),
}));

import { captureOriginTotals } from '../../../connectors/originEngagement/capture';
import {
  CACHE_MS,
  originStatus,
  resetOriginStatus,
} from '../../../connectors/originEngagement/status';
import {
  flushOriginTally,
  readOriginTally,
  resetOriginTally,
  tallyOrigin,
  TALLY_HOURS,
} from '../../../connectors/originEngagement/tally';
import { config } from '../../../config';
import { closePostgres, connectPostgres } from '../../../db/postgres';
import healthRoutes from '../../../routes/health.routes';

const configured = config.federation.originTotals;
const HOUR = 60 * 60_000;

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  state.hashes.clear();
  state.ttls.clear();
  state.ready = true;
  resetOriginTally();
  resetOriginStatus();
});

afterEach(() => {
  config.federation.originTotals = configured;
  vi.useRealTimers();
});

afterAll(async () => {
  await closePostgres();
});

describe('the origin tally', () => {
  it('adds up by hour, under expiring keys', async () => {
    config.federation.originTotals = 'enforce';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(100 * HOUR + 1);
    tallyOrigin('view', 'atproto', 'created', 2);
    await flushOriginTally();
    vi.setSystemTime(101 * HOUR + 1);
    tallyOrigin('view', 'atproto', 'created', 3);
    tallyOrigin('request', 'x', 'throttled');

    await expect(readOriginTally()).resolves.toEqual({
      currentHour: { 'enforce:view:atproto:created': 3, 'enforce:request:x:throttled': 1 },
      previousHour: { 'enforce:view:atproto:created': 2 },
      last24Hours: { 'enforce:view:atproto:created': 5, 'enforce:request:x:throttled': 1 },
    });
    expect([...state.ttls.values()]).toEqual([
      String((TALLY_HOURS + 2) * 3600),
      String((TALLY_HOURS + 2) * 3600),
    ]);
  });

  it('keeps what it could not write for when Redis is back, counted once', async () => {
    state.ready = false;
    tallyOrigin('view', 'atproto', 'failed');
    await expect(readOriginTally()).resolves.toBeNull();
    state.ready = true;
    await readOriginTally();
    const tally = await readOriginTally();
    expect(Object.values(tally?.last24Hours ?? {})).toEqual([1]);
  });

  it('counts what an import carried', async () => {
    config.federation.originTotals = 'shadow';
    captureOriginTotals('atproto', [
      {
        objectUri: 'at://did:plc:abc/app.bsky.feed.post/1',
        counts: { likes: 1 },
        post: 'new',
      },
    ]);
    const tally = await readOriginTally();
    expect(tally?.currentHour).toEqual({ 'shadow:import:atproto:would_record': 1 });
  });
});

describe('GET /health/origin-engagement', () => {
  const app = express().use(healthRoutes);

  it('answers the switches, the table and the counts, with no names', async () => {
    config.federation.originTotals = 'enforce';
    tallyOrigin('view', 'activitypub', 'updated', 4);

    const response = await request(app).get('/health/origin-engagement').expect(200);

    expect(response.body.switches).toEqual({ totals: 'enforce', display: 'off' });
    expect(response.body.table.bytes).toBeGreaterThan(0);
    expect(response.body.counts.currentHour).toEqual({ 'enforce:view:activitypub:updated': 4 });
    expect(Object.keys(response.body).sort()).toEqual([
      'counts',
      'generatedAt',
      'switches',
      'table',
    ]);
  });

  it('still answers, without counts, when Redis cannot', async () => {
    state.ready = false;
    const response = await request(app).get('/health/origin-engagement').expect(200);
    expect(response.body.counts).toBeNull();
    expect(response.body.switches).toBeDefined();
  });

  it('is computed once per interval however often it is asked', async () => {
    const now = Date.now();
    const first = await originStatus(now);
    tallyOrigin('view', 'x', 'created');
    await expect(originStatus(now + CACHE_MS - 1)).resolves.toBe(first);
    await expect(originStatus(now + CACHE_MS)).resolves.not.toBe(first);
  });
});
