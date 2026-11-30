/** The quality store's writer: every pressure drops, and a struggling database is left alone. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUALITY_STORE_LIMITS } from '../services/quality/store/limits';
import { Backoff, WriteBehind } from '../services/quality/store/writeBehind';
import { metrics } from '../utils/metrics';

const dropped = (reason: string) =>
  metrics.getCounter('quality_store_dropped_total', { table: 'post_quality', reason });

function writer(options: { maxPending?: number; maxWritesPerHour?: number } = {}) {
  const batches: string[][] = [];
  const write = vi.fn(async (entries: ReadonlyMap<string, number>) => {
    batches.push([...entries.keys()]);
    return entries.size;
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
    const { subject, batches } = writer({ maxWritesPerHour: 2 });
    for (const key of ['a', 'b', 'c']) subject.offer(key, 1);
    await subject.flush();
    await subject.flush();
    expect(batches).toEqual([['a', 'b']]);
    expect(dropped('budget')).toBe(1);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    subject.offer('d', 1);
    await subject.flush();
    expect(batches.at(-1)).toEqual(['d']);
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

  it('rests after a slow write', async () => {
    const { subject, write } = writer();
    write.mockImplementationOnce(async (entries) => {
      vi.setSystemTime(Date.now() + QUALITY_STORE_LIMITS.slowMs + 1);
      return entries.size;
    });
    subject.offer('a', 1);
    await subject.flush();
    subject.offer('b', 1);
    await subject.flush();
    expect(write).toHaveBeenCalledTimes(1);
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
