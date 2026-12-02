/**
 * The bounds when the shared cache Redis loses the feature's keys (they carry a
 * TTL, so memory pressure evicts them): a process still holds its own ceilings
 * and backoffs. And a claim taken in `shadow`, which read nothing, never holds
 * back a read in `enforce`.
 *
 * The Redis here forgets everything: every claim finds no key, which is what an
 * eviction looks like to the scripts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  evals: [] as Array<{ script: string; keys: string[] }>,
  activitypub: vi.fn(),
}));

vi.mock('../../../utils/redis', () => ({
  getRedisClient: () => ({
    isReady: true,
    eval: async (script: string, { keys }: { keys: string[] }) => {
      state.evals.push({ script, keys });
      // A claim over an empty Redis takes every post it is asked for.
      if (script.includes("return {'backoff'}")) {
        const posts = keys.filter((key) => /:(read|shadow):/.test(key));
        return ['ok', ...posts.map((_, index) => String(index))];
      }
      return 1;
    },
  }),
  reportRedisConnectionFailure: vi.fn(),
}));
vi.mock('../../../connectors/originEngagement/fetch', () => ({
  BLUESKY_BATCH: 25,
  fetchBlueskyCounts: vi.fn(),
  fetchXCounts: vi.fn(),
  fetchActivityPubCounts: state.activitypub,
}));
vi.mock('../../../db/posts/originEngagementRepository', () => ({
  readOriginRows: async () => new Map(),
  recordOriginMiss: vi.fn(),
}));
vi.mock('../../../connectors/originEngagement/record', () => ({
  recordOriginTotals: async () => [],
  refreshIntervalMs: () => 60 * 60_000,
}));

import { config } from '../../../config';
import {
  CLAIMS_PER_HOUR,
  originKeys,
  REQUESTS_PER_MINUTE,
} from '../../../connectors/originEngagement/limits';
import {
  reserveProcessRead,
  resetLocalGuard,
} from '../../../connectors/originEngagement/localGuard';
import {
  originRefreshIdle,
  refreshViewedOriginTotals,
  resetOriginRefresh,
} from '../../../connectors/originEngagement/refresh';

const configured = config.federation.originTotals;
let seq = 0;

const post = (host: string) => ({
  id: `evicted-${(seq += 1)}`,
  visibility: 'public',
  status: 'published',
  createdAt: new Date(),
  federation: { activityId: `https://${host}/notes/${seq}` },
});

async function view(host: string, count = 1): Promise<void> {
  refreshViewedOriginTotals(Array.from({ length: count }, () => post(host)));
  await new Promise((resolve) => setImmediate(resolve));
  await originRefreshIdle();
}

beforeEach(() => {
  config.federation.originTotals = 'enforce';
  resetOriginRefresh();
  state.evals.length = 0;
  state.activitypub.mockResolvedValue({ kind: 'ok', counts: { likes: 1 } });
});

afterEach(() => {
  config.federation.originTotals = configured;
  vi.useRealTimers();
  state.activitypub.mockReset();
});

describe('when Redis has lost the keys', () => {
  it('sends one server no more than the fleet budget from one process', async () => {
    await view('busy.example', 40);
    expect(state.activitypub).toHaveBeenCalledTimes(REQUESTS_PER_MINUTE.activitypub.perHost);
  });

  it('holds all servers together to the network budget', async () => {
    for (let index = 0; index < 40; index += 1) await view(`s${index}.example`);
    expect(state.activitypub).toHaveBeenCalledTimes(REQUESTS_PER_MINUTE.activitypub.perNetwork);
  });

  it('still leaves alone a host that asked to be', async () => {
    state.activitypub.mockResolvedValue({ kind: 'status', status: 429, retryAfter: '3600' });
    await view('slow.example');
    // Past the pause a refusal leaves, and past a rate window.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await view('slow.example');
    expect(state.activitypub).toHaveBeenCalledTimes(1);
  });

  it('never claims past the hourly allowance from one process', () => {
    resetLocalGuard();
    const limits = { perHost: 1e9, perNetwork: 1e9, claimsPerHour: CLAIMS_PER_HOUR };
    let claimed = 0;
    for (let index = 0; index < 100; index += 1) {
      const answer = reserveProcessRead('atproto', 'bluesky', 25, limits);
      if (answer.status === 'ok') claimed += answer.claims;
    }
    expect(claimed).toBe(CLAIMS_PER_HOUR);
    expect(reserveProcessRead('atproto', 'bluesky', 1, limits)).toEqual({ status: 'allowance' });
  });

  it('gives back what a refused fleet claim did not use', () => {
    resetLocalGuard();
    const limits = { perHost: 1, perNetwork: 1, claimsPerHour: 5 };
    const first = reserveProcessRead('x', 'fx', 5, limits);
    if (first.status !== 'ok') throw new Error('expected room');
    first.refund(first.claims, true);
    expect(reserveProcessRead('x', 'fx', 5, limits)).toMatchObject({ status: 'ok', claims: 5 });
  });
});

describe('claims of the two modes', () => {
  it('are separate keys, so a measurement never delays a first read', async () => {
    config.federation.originTotals = 'shadow';
    const measured = originKeys.post('p');
    config.federation.originTotals = 'enforce';
    expect(originKeys.post('p')).not.toBe(measured);
    // Neither is the key shadow claims were written under before.
    for (const key of [measured, originKeys.post('p')]) {
      expect(key).not.toBe('engagement:origin:v3:post:p');
    }
  });
});
