/** The quality store's writer: every pressure drops, and a struggling database is left alone. */

import { DrizzleQueryError } from 'drizzle-orm/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUALITY_STORE_LIMITS } from '../services/quality/store/limits';
import { Backoff, WriteBehind } from '../services/quality/store/writeBehind';
import { describeQueryError } from '../utils/describeQueryError';
import { logger } from '../utils/logger';
import { metrics } from '../utils/metrics';

const dropped = (reason: string) =>
  metrics.getCounter('quality_store_dropped_total', { table: 'post_quality', reason });

function writer(options: { maxPending?: number; maxWritesPerHour?: number } = {}) {
  const batches: string[][] = [];
  // An entry of 0 matches what is held; any other value is one row to write.
  const write = vi.fn(async (entries: ReadonlyMap<string, number>, maxRows: number) => {
    batches.push([...entries.keys()]);
    const differing = [...entries.values()].filter((value) => value !== 0).length;
    const written = Math.min(differing, maxRows);
    return { written, overBudget: differing - written };
  });
  const subject = new WriteBehind<number>({
    table: 'post_quality',
    maxPending: options.maxPending ?? 10,
    maxWritesPerHour: options.maxWritesPerHour ?? 100,
    write,
  });
  return { subject, write, batches };
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-10T12:00:00Z') });
  metrics.reset();
});
afterEach(() => vi.useRealTimers());

describe('WriteBehind', () => {
  it('writes what gathered, one entry per key, after the interval', async () => {
    const { subject, batches } = writer();
    subject.offer('a', 1);
    subject.offer('a', 2);
    subject.offer('b', 3);
    expect(batches).toEqual([]);
    await vi.advanceTimersByTimeAsync(QUALITY_STORE_LIMITS.flushIntervalMs);
    expect(batches).toEqual([['a', 'b']]);
  });

  it('drops what does not fit the buffer', async () => {
    const { subject, batches } = writer({ maxPending: 2 });
    for (const key of ['a', 'b', 'c']) subject.offer(key, 1);
    await subject.flush();
    expect(batches).toEqual([['a', 'b']]);
    expect(dropped('full')).toBe(1);
  });

  it('never writes past the hourly budget, and renews it an hour later', async () => {
    const { subject, write } = writer({ maxWritesPerHour: 2 });
    for (const key of ['a', 'b', 'c']) subject.offer(key, 1);
    await subject.flush();
    expect(write.mock.lastCall?.[1]).toBe(2);
    expect(dropped('budget')).toBe(1);

    // Spent: nothing is even looked up.
    subject.offer('d', 1);
    await subject.flush();
    expect(write).toHaveBeenCalledTimes(1);
    expect(dropped('budget')).toBe(2);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    subject.offer('e', 1);
    await subject.flush();
    expect(write.mock.lastCall?.[1]).toBe(2);
  });

  it('looks every entry up near the end of the budget: only rows written count', async () => {
    const { subject, write, batches } = writer({ maxWritesPerHour: 2 });
    subject.offer('first', 1);
    await subject.flush();

    for (const key of ['same-1', 'same-2', 'same-3']) subject.offer(key, 0);
    subject.offer('changed', 1);
    await subject.flush();

    expect(batches.at(-1)).toEqual(['same-1', 'same-2', 'same-3', 'changed']);
    expect(write.mock.lastCall?.[1]).toBe(1);
    expect(dropped('budget')).toBe(0);
    expect(dropped('full')).toBe(0);
  });

  it('drops a failed batch and rests before the next', async () => {
    const { subject, write } = writer();
    write.mockRejectedValueOnce(new Error('statement timeout'));
    subject.offer('a', 1);
    await subject.flush();
    expect(dropped('failed')).toBe(1);

    subject.offer('b', 1);
    await subject.flush();
    expect(write).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(QUALITY_STORE_LIMITS.backoff.baseMs);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('logs a failed write without the statement or its values', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const ids = Array.from({ length: 2000 }, (_, index) => `account-${index}`);
    const cause = Object.assign(new Error(`canceling statement due to statement timeout`), {
      code: '57014',
    });
    const { subject, write } = writer();
    write.mockRejectedValueOnce(
      new DrizzleQueryError(`select * from account_quality where oxy_user_id in (...)`, ids, cause),
    );
    subject.offer('a', 1);
    await subject.flush();

    expect(warn).toHaveBeenCalledWith('[Quality] store write failed; batch dropped', {
      table: 'post_quality',
      entries: 1,
      code: '57014',
      constraint: undefined,
      kind: 'Error',
      cause: 'canceling statement due to statement timeout',
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('account-');
    expect(logged).not.toContain('select');
    warn.mockRestore();
  });

  it('rests after a slow write', async () => {
    const { subject, write } = writer();
    write.mockImplementationOnce(async (entries) => {
      vi.setSystemTime(Date.now() + QUALITY_STORE_LIMITS.slowMs + 1);
      return { written: entries.size, overBudget: 0 };
    });
    subject.offer('a', 1);
    await subject.flush();
    subject.offer('b', 1);
    await subject.flush();
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe('describeQueryError', () => {
  it('bounds the message underneath, and says nothing of a wrapper with none', () => {
    const long = new DrizzleQueryError('select 1', [], new Error('x'.repeat(5000)));
    expect(describeQueryError(long).cause).toHaveLength(200);
    const bare = new Error('Failed query: select 1\nparams: account-1');
    expect(describeQueryError(bare).cause).toBeUndefined();
  });
});

describe('Backoff', () => {
  it('doubles each time in a row up to its ceiling, and forgets on recovery', () => {
    const { baseMs, maxMs } = QUALITY_STORE_LIMITS.backoff;
    const backoff = new Backoff();
    backoff.struggled(0);
    expect(backoff.restingForMs(0)).toBe(baseMs);
    backoff.struggled(0);
    expect(backoff.restingForMs(0)).toBe(2 * baseMs);
    for (let index = 0; index < 20; index += 1) backoff.struggled(0);
    expect(backoff.restingForMs(0)).toBe(maxMs);
    backoff.recovered();
    expect(backoff.restingForMs(0)).toBe(0);
  });
});
