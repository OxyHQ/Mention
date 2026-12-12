import { describe, expect, it } from 'bun:test';
import { createMemoryRedis } from '../../../__tests__/helpers/memoryRedis';
import type { RedisClientType } from '../../../utils/redis';
import {
  createFaircoinHistoryReader,
  downsample,
  endAtCurrent,
  historyOf,
  isHistoryRange,
  MAX_HISTORY_POINTS,
  mergeSamples,
  type PricePoint,
  parseHistory,
} from '../faircoinHistory';
import { EXPLORER_BASE_URL } from '../faircoinMarket';
import {
  createFaircoinPriceSamples,
  parseSampleMember,
  SAMPLES_KEPT_MS,
} from '../faircoinPriceSamples';

const T0 = Date.parse('2026-12-11T12:00:00.000Z');
const MIN = 60_000;
const at = (ms: number) => new Date(ms).toISOString();

describe('the Explorer history', () => {
  it('keeps the points with a positive price and a time, oldest first, one per time', () => {
    const body = {
      history: [
        { price_usd: 0.5, timestamp: at(T0 + 10 * MIN) },
        { price_usd: 0.49, timestamp: at(T0) },
        { price_usd: 0.49, timestamp: at(T0) },
        { price_usd: 0, timestamp: at(T0 + MIN) },
        { price_usd: Number.NaN, timestamp: at(T0 + 2 * MIN) },
        { price_usd: '0.5', timestamp: at(T0 + 3 * MIN) },
        { price_usd: 0.51, timestamp: 'later' },
        null,
      ],
      period: '24h',
      source: 'wfair-base',
    };
    expect(parseHistory(body)).toEqual([
      { at: T0, usd: 0.49 },
      { at: T0 + 10 * MIN, usd: 0.5 },
    ]);
    expect(() => parseHistory({ history: 'none' })).toThrow();
  });

  it('knows its ranges', () => {
    expect(['1d', '1w', '1m', '1y', 'all'].every(isHistoryRange)).toBe(true);
    expect(isHistoryRange('24h')).toBe(false);
    expect(isHistoryRange(undefined)).toBe(false);
  });
});

describe('downsample', () => {
  const line = (n: number): PricePoint[] =>
    Array.from({ length: n }, (_, i) => ({ at: T0 + i * MIN, usd: 1 + Math.sin(i / 7) }));

  it('leaves a short line as it is', () => {
    expect(downsample(line(50))).toEqual(line(50));
  });

  it('keeps at most the maximum, the first and the last, in order', () => {
    const points = line(2000);
    const kept = downsample(points);
    expect(kept).toHaveLength(MAX_HISTORY_POINTS);
    expect(kept[0]).toEqual(points[0]);
    expect(kept[kept.length - 1]).toEqual(points[points.length - 1]);
    const times = kept.map((p) => p.at);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(times.length);
  });

  it('keeps a spike', () => {
    const points = line(1000).map((p) => ({ ...p, usd: 1 }));
    points[517] = { at: T0 + 517 * MIN, usd: 9 };
    expect(downsample(points, 50).some((p) => p.usd === 9)).toBe(true);
  });
});

describe('mergeSamples', () => {
  it('fills the Explorer’s points with ours, one per moment', () => {
    const explorer = [
      { at: T0, usd: 0.49 },
      { at: T0 + 5 * MIN, usd: 0.5 },
    ];
    const samples = [
      { at: T0 - 10 * MIN, usd: 0.4 }, // before the window
      { at: T0 + 10_000, usd: 0.48 }, // the same moment as the Explorer's first
      { at: T0 + 2 * MIN, usd: 0.495 },
      { at: T0 + 6 * MIN, usd: 0.51 },
    ];
    expect(mergeSamples(explorer, samples, T0)).toEqual([
      { at: T0, usd: 0.49 },
      { at: T0 + 2 * MIN, usd: 0.495 },
      { at: T0 + 5 * MIN, usd: 0.5 },
      { at: T0 + 6 * MIN, usd: 0.51 },
    ]);
  });
});

describe('the wire history', () => {
  it('has no volume while no source has one', () => {
    const history = historyOf('1w', [{ at: T0, usd: 0.49 }]);
    expect(history).toEqual({
      range: '1w',
      points: [{ at: at(T0), usd: 0.49, volumeUsd: null }],
      hasVolume: false,
      updatedAt: at(T0),
    });
  });

  it('ends at the current price when that is newer, and only then', () => {
    const history = historyOf('1d', [
      { at: T0, usd: 0.49 },
      { at: T0 + MIN, usd: 0.5 },
    ]);
    const ended = endAtCurrent(history, { at: at(T0 + 2 * MIN), usd: 0.52 });
    expect(ended.points.map((p) => p.usd)).toEqual([0.49, 0.5, 0.52]);
    expect(ended.updatedAt).toBe(at(T0 + 2 * MIN));
    expect(endAtCurrent(history, { at: at(T0), usd: 0.6 })).toBe(history);
    expect(endAtCurrent(history, null)).toBe(history);
  });

  it('stays within the maximum when it ends at the current price', () => {
    const full = historyOf(
      'all',
      Array.from({ length: MAX_HISTORY_POINTS }, (_, i) => ({ at: T0 + i * MIN, usd: 0.5 })),
    );
    const ended = endAtCurrent(full, { at: at(T0 + 1000 * MIN), usd: 0.6 });
    expect(ended.points).toHaveLength(MAX_HISTORY_POINTS);
    expect(ended.points[0]).toEqual(full.points[0]);
    expect(ended.points.at(-1)?.usd).toBe(0.6);
  });
});

describe('createFaircoinHistoryReader', () => {
  const passThrough = {
    getOrComputeConfirmed: async <T>(_key: string, compute: () => Promise<T>) => compute(),
  };
  const explorer = (body: unknown, status = 200) => {
    const asked: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      asked.push(String(input));
      return Response.json(body, { status });
    }) as typeof fetch;
    return { asked, fetchImpl };
  };

  it('asks the Explorer for the range’s period and merges our samples into a day', async () => {
    const { asked, fetchImpl } = explorer({
      history: [
        { price_usd: 0.49, timestamp: at(T0) },
        { price_usd: 0.5, timestamp: at(T0 + 5 * MIN) },
      ],
    });
    const reader = createFaircoinHistoryReader({
      fetchImpl,
      now: () => T0 + 24 * 60 * MIN,
      samples: { since: async () => [{ at: T0 + 2 * MIN, usd: 0.495 }] },
      cacheFor: () => passThrough,
    });
    const day = await reader.read('1d');
    expect(asked).toEqual([`${EXPLORER_BASE_URL}/api/price/history?period=24h`]);
    expect(day?.points.map((p) => p.usd)).toEqual([0.49, 0.495, 0.5]);

    const week = await reader.read('1w');
    expect(asked[1]).toBe(`${EXPLORER_BASE_URL}/api/price/history?period=7d`);
    expect(week?.points.map((p) => p.usd)).toEqual([0.49, 0.5]);
  });

  it('reads a day without samples when they cannot be read', async () => {
    const { fetchImpl } = explorer({ history: [{ price_usd: 0.49, timestamp: at(T0) }] });
    const reader = createFaircoinHistoryReader({
      fetchImpl,
      samples: { since: async () => Promise.reject(new Error('down')) },
      cacheFor: () => passThrough,
    });
    expect((await reader.read('1d'))?.points).toHaveLength(1);
  });

  it('is null while the Explorer fails and nothing is kept', async () => {
    const { fetchImpl } = explorer({ error: 'down' }, 502);
    const reader = createFaircoinHistoryReader({ fetchImpl, cacheFor: () => passThrough });
    expect(await reader.read('1m')).toBeNull();
  });
});

describe('the price samples', () => {
  const samplesOver = (redis: ReturnType<typeof createMemoryRedis>) =>
    createFaircoinPriceSamples(() => redis as unknown as RedisClientType);

  it('keeps at most one a minute and reads them back oldest first', async () => {
    const redis = createMemoryRedis();
    const samples = samplesOver(redis);
    const now = Date.now();
    await samples.record(now, 0.49);
    await samples.record(now + 30_000, 0.6); // within the minute: not kept
    await samples.record(now + MIN, 0.5);
    expect(await samples.since(now - MIN)).toEqual([
      { at: now, usd: 0.49 },
      { at: now + MIN, usd: 0.5 },
    ]);
    expect(await samples.since(now + 1)).toEqual([{ at: now + MIN, usd: 0.5 }]);
  });

  it('drops the samples older than two days', async () => {
    const redis = createMemoryRedis();
    const samples = samplesOver(redis);
    const now = Date.now();
    await samples.record(now - SAMPLES_KEPT_MS - MIN, 0.4);
    await samples.record(now, 0.5);
    expect(await samples.since(0)).toEqual([{ at: now, usd: 0.5 }]);
  });

  it('keeps nothing and reads nothing without Redis, and never throws', async () => {
    const redis = { ...createMemoryRedis(), isReady: false };
    const samples = samplesOver(redis as ReturnType<typeof createMemoryRedis>);
    await samples.record(Date.now(), 0.5);
    expect(await samples.since(0)).toEqual([]);
  });

  it('reads a member back, and refuses a broken one', () => {
    expect(parseSampleMember(`${T0}:0.49`)).toEqual({ at: T0, usd: 0.49 });
    expect(parseSampleMember('x:0.49')).toBeNull();
    expect(parseSampleMember(`${T0}:0`)).toBeNull();
  });
});
