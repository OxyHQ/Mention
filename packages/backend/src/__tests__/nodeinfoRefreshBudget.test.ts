/**
 * The nodeinfo statistics refresh runs under its own statement budget, and a
 * failed refresh is not retried on every hit.
 *
 * On the request pool's 15 s `statement_timeout` the external count was
 * cancelled whenever the cache was cold, and the stale entry made every
 * `/nodeinfo/2.0` hit start the same doomed scan again (41-53 an hour on
 * 2026-11-29).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const tryAcquire = vi.hoisted(() =>
  vi.fn(async (): Promise<import('../utils/redisLock').LockAttempt> => ({ status: 'unavailable' })),
);
vi.mock('../utils/redisLock', () => ({ createRedisLock: () => ({ tryAcquire }) }));

const { budgets, outcome } = vi.hoisted(() => ({
  budgets: [] as number[],
  outcome: { fail: false },
}));

vi.mock('../utils/withStatementTimeout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/withStatementTimeout')>();
  return {
    ...actual,
    withStatementTimeout: vi.fn(async (ms: number) => {
      budgets.push(ms);
      if (outcome.fail) throw Object.assign(new Error('canceled'), { code: '57014' });
      return {
        measuredAt: 1,
        local: { posts: 1, comments: 0, total: 1 },
        external: { posts: 2, comments: 0, total: 2 },
        combined: { posts: 3, comments: 0, total: 3 },
        externalActors: { count: 4, exact: false },
      };
    }),
  };
});

import {
  nodeinfoStatisticsCached,
  resetNodeinfoRefreshBackoffForTests,
} from '../services/federation/nodeinfoCache';

afterEach(() => {
  budgets.length = 0;
  outcome.fail = false;
  resetNodeinfoRefreshBackoffForTests();
  vi.useRealTimers();
});

describe('nodeinfo statistics refresh', () => {
  it('measures under a 120 s statement budget, not the request pool 15 s', async () => {
    await expect(nodeinfoStatisticsCached()).resolves.toMatchObject({ combined: { total: 3 } });
    expect(budgets).toEqual([120_000]);
  });

  it('does not duplicate a different replica’s count or back off when it holds the lock', async () => {
    tryAcquire.mockResolvedValueOnce({ status: 'held' });
    await expect(nodeinfoStatisticsCached()).rejects.toThrow(/refreshing/);
    expect(budgets).toEqual([]);
    const release = vi.fn(async () => {});
    tryAcquire.mockResolvedValueOnce({ status: 'acquired', release });
    await expect(nodeinfoStatisticsCached()).resolves.toMatchObject({ combined: { total: 3 } });
    expect(budgets).toEqual([120_000]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('stops waiting for a cold count without cancelling it or issuing another', async () => {
    vi.useFakeTimers();
    const gate = Promise.withResolvers<import('../utils/redisLock').LockAttempt>();
    tryAcquire.mockReturnValueOnce(gate.promise);
    const check = expect(nodeinfoStatisticsCached()).rejects.toThrow(/refreshing/);
    await vi.advanceTimersByTimeAsync(1001);
    await check;
    const second = nodeinfoStatisticsCached();
    gate.resolve({ status: 'unavailable' });
    await expect(second).resolves.toMatchObject({ combined: { total: 3 } });
    expect(budgets).toEqual([120_000]);
  });

  it('after a failed refresh, does not ask the database again for 10 minutes', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-29T17:00:00Z'), toFake: ['Date'] });
    outcome.fail = true;
    await expect(nodeinfoStatisticsCached()).rejects.toThrow();
    await expect(nodeinfoStatisticsCached()).rejects.toThrow(/backing off/);
    expect(budgets).toHaveLength(1);

    outcome.fail = false;
    vi.setSystemTime(new Date('2026-11-29T17:10:01Z'));
    await expect(nodeinfoStatisticsCached()).resolves.toMatchObject({ combined: { total: 3 } });
    expect(budgets).toHaveLength(2);
  });
});
