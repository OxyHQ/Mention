/**
 * The pure rules of federated retention: when a post was imported, the id space
 * the walk reads, the deadlines, and the load gate.
 */

import { uuidv7 } from '@oxy.so/db';
import { describe, expect, it } from 'vitest';
import {
  createRetentionGate,
  isRetentionHour,
  parseRetentionWindow,
  RetentionStoppedError,
} from '../../services/federation/retention/gate';
import { nightKey } from '../../services/federation/retention/night';
import {
  idFloor,
  idTime,
  importedAt,
  laneRules,
  nightlyScanLimit,
  segmentRange,
} from '../../services/federation/retention/policy';

const NOW = new Date('2026-11-30T03:00:00.000Z');
const IMPORTED = new Date('2026-09-01T12:34:56.789Z');
const objectId = (at: Date): string =>
  `${Math.floor(at.getTime() / 1000)
    .toString(16)
    .padStart(8, '0')}0123456789abcdef`;

describe('when a post was imported', () => {
  it('reads the time of both id shapes', () => {
    expect(idTime(uuidv7(), new Date())?.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(idTime(`${idFloor('uuid', IMPORTED).slice(0, 24)}abcdefabcdef`, NOW)).toEqual(IMPORTED);
    expect(idTime(objectId(IMPORTED), NOW)).toEqual(new Date('2026-09-01T12:34:56.000Z'));
  });

  it.each([
    ['', 'empty'],
    ['abc', 'neither shape'],
    ['ffffffffffffffffffffffff', 'a time that has not happened'],
    ['000000010000000000000000', 'a time before any import'],
    ['0190a000-0000-4000-8000-000000000000', 'another uuid version'],
  ])('knows no time for %s (%s)', (id) => {
    expect(idTime(id, NOW)).toBeNull();
  });

  it('takes the latest of the id, the ledger and the publication date', () => {
    const id = objectId(IMPORTED);
    const later = new Date('2026-10-01T00:00:00.000Z');
    const earlier = new Date('2020-01-01T00:00:00.000Z');

    expect(importedAt({ id, createdAt: earlier, ledgerAt: null }, NOW)).toEqual(
      new Date('2026-09-01T12:34:56.000Z'),
    );
    expect(importedAt({ id, createdAt: earlier, ledgerAt: later }, NOW)).toEqual(later);
    expect(importedAt({ id, createdAt: later, ledgerAt: earlier }, NOW)).toEqual(later);
    expect(importedAt({ id: 'x', createdAt: earlier, ledgerAt: later }, NOW)).toBeNull();
  });
});

describe('the walk', () => {
  const [standard, short] = laneRules();

  it('orders each id shape by time, and keeps the two apart', () => {
    const earlier = new Date('2026-09-01T00:00:00.000Z');
    expect(idFloor('uuid', earlier) < idFloor('uuid', IMPORTED)).toBe(true);
    expect(idFloor('legacy', earlier) < idFloor('legacy', IMPORTED)).toBe(true);
    // Every uuid v7 sorts below every legacy id.
    expect(uuidv7() < segmentRange('legacy', standard, NOW).after).toBe(true);
  });

  it('gives each deadline its own range', () => {
    const at90 = new Date(NOW.getTime() - 90 * 86_400_000);
    const at30 = new Date(NOW.getTime() - 30 * 86_400_000);

    expect(segmentRange('uuid', standard, NOW)).toEqual({
      after: '0',
      before: idFloor('uuid', at90),
    });
    expect(segmentRange('uuid', short, NOW)).toEqual({
      after: idFloor('uuid', at90),
      before: idFloor('uuid', at30),
    });
  });

  it('only lets a deadline grow', () => {
    expect(() => laneRules({ standardAgeDays: 89 })).toThrow();
    expect(() => laneRules({ shortAgeDays: 29 })).toThrow();
    expect(() => laneRules({ shortAgeDays: 91 })).toThrow();
    expect(laneRules({ standardAgeDays: 180, shortAgeDays: 60 })).toMatchObject([
      { lane: 'standard', minAgeDays: 180, belowMinimumOnly: false, restarts: true },
      { lane: 'short', minAgeDays: 60, maxAgeDays: 180, belowMinimumOnly: true, restarts: false },
    ]);
  });

  it('reads a bounded number of posts for any deletion cap', () => {
    expect(nightlyScanLimit(1)).toBe(200_000);
    expect(nightlyScanLimit(100_000)).toBe(1_000_000);
  });
});

describe('a night', () => {
  it('is one across a window that wraps midnight', () => {
    expect(nightKey(new Date('2026-11-30T22:30:00Z'))).toBe('2026-11-30');
    expect(nightKey(new Date('2026-12-01T05:30:00Z'))).toBe('2026-11-30');
    expect(nightKey(new Date('2026-12-01T22:30:00Z'))).toBe('2026-12-01');
  });
});

describe('the batch gate', () => {
  const at = (hour: number) => Date.UTC(2026, 10, 30, hour, 0, 0);

  it('defaults to 02-07 UTC and never opens in the 01:00 hour', () => {
    const window = parseRetentionWindow(undefined);
    expect([1, 2, 6, 7].map((hour) => isRetentionHour(window, at(hour)))).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(isRetentionHour(parseRetentionWindow('always'), at(1))).toBe(false);
    expect(isRetentionHour(parseRetentionWindow('00-04'), at(1))).toBe(false);
    expect(() => parseRetentionWindow('7-7')).toThrow();
  });

  const clocked = (start: number, options: { signal?: AbortSignal } = {}) => {
    let clock = start;
    const rests: number[] = [];
    const gate = createRetentionGate({
      window: parseRetentionWindow('02-07'),
      pauseMs: 500,
      slowBatchMs: 1_000,
      maxConsecutiveSlow: 3,
      backoff: { baseMs: 10_000, maxMs: 15_000 },
      now: () => clock,
      sleep: async (ms) => {
        rests.push(ms);
        clock += ms;
      },
      ...options,
    });
    return {
      gate,
      rests,
      batch: async (ms: number, fails = false) => {
        await gate.beforeBatch();
        clock += ms;
        if (fails) gate.failed();
      },
    };
  };

  it('rests at least as long as the batch took', async () => {
    const { batch, rests } = clocked(at(3));
    await batch(100);
    await batch(900);
    await batch(0);
    expect(rests).toEqual([500, 900]);
  });

  it('backs off on slow and failed batches, then stops', async () => {
    const { gate, batch, rests } = clocked(at(3));
    await batch(5_000);
    await batch(10, true);
    await batch(5_000);
    await expect(gate.beforeBatch()).rejects.toMatchObject({ reason: 'database-slow' });
    expect(rests).toEqual([10_000, 15_000]);
  });

  it('forgets the count after a fast batch', async () => {
    const { gate, batch } = clocked(at(3));
    await batch(5_000);
    await batch(5_000);
    await batch(10);
    await batch(5_000);
    await batch(5_000);
    await expect(gate.beforeBatch()).resolves.toBeUndefined();
  });

  it('stops when the window closes, even during a rest', async () => {
    const closed = clocked(at(12));
    await expect(closed.gate.beforeBatch()).rejects.toBeInstanceOf(RetentionStoppedError);

    const closing = clocked(at(7) - 200);
    await closing.batch(100);
    await expect(closing.gate.beforeBatch()).rejects.toMatchObject({ reason: 'window-closed' });
  });

  it('stops when told to, and does not sit out a rest first', async () => {
    const controller = new AbortController();
    const gate = createRetentionGate({
      window: parseRetentionWindow('02-07'),
      pauseMs: 60_000,
      signal: controller.signal,
      now: () => at(3),
    });
    await gate.beforeBatch();
    const resting = gate.beforeBatch();
    setTimeout(() => controller.abort(), 10);
    await expect(resting).rejects.toMatchObject({ reason: 'aborted' });
    await expect(gate.beforeBatch()).rejects.toMatchObject({ reason: 'aborted' });
  });
});
