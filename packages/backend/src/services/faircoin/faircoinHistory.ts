/**
 * FAIR's price history, for the `$FAIR` page's chart: the FairCoin Explorer's public history, read here
 * and never by a client, downsampled and kept in the shared cache.
 *
 *   GET /api/price/history?period=24h|7d|30d|1y|all
 *                   -> { history: [{ price_usd, timestamp }], period, source }
 *                      (USD per FAIR, price only: no volume; the history starts on 2026-07-16)
 *
 * The Explorer's day is coarse (a point every five minutes), so the market watcher keeps its own samples of
 * the price it reads every 45 s (`faircoinPriceSamples.ts`, Redis, two days): a day's history is the
 * Explorer's points with ours between them. Each range is kept as long as it can change visibly (a day a
 * minute, a week five, a month fifteen, a year or everything an hour); the last good copy is served while
 * the Explorer fails. The route then ends the history at the market's current price, so the chart's last
 * point is the price the header shows.
 */

import type {
  FaircoinHistory,
  FaircoinHistoryPoint,
  FaircoinHistoryRange,
} from '@mention/shared-types';
import { type Cache, createCache } from '../../utils/cache';
import { logger } from '../../utils/logger';
import { EXPLORER_BASE_URL } from './faircoinMarket';
import { type FaircoinPriceSamples, faircoinPriceSamples } from './faircoinPriceSamples';

/** A point as the history is computed: its time in epoch ms. */
export interface PricePoint {
  at: number;
  usd: number;
}

export const HISTORY_RANGES: readonly FaircoinHistoryRange[] = ['1d', '1w', '1m', '1y', 'all'];

/** Each range's Explorer period, its span (`null`: everything) and how long it is served as it is. */
export const RANGE_SOURCES: Record<
  FaircoinHistoryRange,
  { period: string; spanMs: number | null; freshMs: number }
> = {
  '1d': { period: '24h', spanMs: 24 * 60 * 60_000, freshMs: 60_000 },
  '1w': { period: '7d', spanMs: 7 * 24 * 60 * 60_000, freshMs: 5 * 60_000 },
  '1m': { period: '30d', spanMs: 30 * 24 * 60 * 60_000, freshMs: 15 * 60_000 },
  '1y': { period: '1y', spanMs: 365 * 24 * 60 * 60_000, freshMs: 60 * 60_000 },
  all: { period: 'all', spanMs: null, freshMs: 60 * 60_000 },
};

/** The most points a history carries: more than a phone's plot has pixels to tell apart. */
export const MAX_HISTORY_POINTS = 200;
/** Two points closer than this are one: the Explorer's and a sample of the same moment. */
const SAME_MOMENT_MS = 20_000;
const KEPT_SECONDS = 6 * 24 * 60 * 60;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export function isHistoryRange(value: unknown): value is FaircoinHistoryRange {
  return typeof value === 'string' && (HISTORY_RANGES as readonly string[]).includes(value);
}

/** The Explorer's `/api/price/history` body: its points with a positive price and a time, oldest first, one per time. */
export function parseHistory(body: unknown): PricePoint[] {
  const history =
    typeof body === 'object' && body !== null ? (body as { history?: unknown }).history : undefined;
  if (!Array.isArray(history)) throw new Error('the FairCoin history is not a list');
  const points: PricePoint[] = [];
  for (const entry of history) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { price_usd: usd, timestamp } = entry as { price_usd?: unknown; timestamp?: unknown };
    const at = typeof timestamp === 'string' ? Date.parse(timestamp) : Number.NaN;
    if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0 || !Number.isFinite(at))
      continue;
    points.push({ at, usd });
  }
  return dedupe(points, 0);
}

/** Sorted oldest first, keeping the first of any points less than `withinMs` after the one kept before. */
function dedupe(points: readonly PricePoint[], withinMs: number): PricePoint[] {
  const sorted = [...points].sort((a, b) => a.at - b.at);
  const kept: PricePoint[] = [];
  for (const point of sorted) {
    const last = kept[kept.length - 1];
    if (last && point.at - last.at <= withinMs) continue;
    kept.push(point);
  }
  return kept;
}

/** The Explorer's points and our samples from the first of its points on, as one line: ours fill between its. */
export function mergeSamples(
  explorer: readonly PricePoint[],
  samples: readonly PricePoint[],
  from: number,
): PricePoint[] {
  return dedupe([...explorer, ...samples.filter((s) => s.at >= from)], SAME_MOMENT_MS);
}

/**
 * At most `max` points, as the line looks: largest-triangle-three-buckets (Steinarsson), which keeps the
 * first and the last and, in each bucket between, the point that makes the largest triangle with the one
 * kept before and the next bucket's mean, so the peaks and the dips stay.
 */
export function downsample(
  points: readonly PricePoint[],
  max: number = MAX_HISTORY_POINTS,
): PricePoint[] {
  if (max < 3 || points.length <= max) return [...points];
  const point = (i: number) => points[i] as PricePoint;
  const kept: PricePoint[] = [point(0)];
  const every = (points.length - 2) / (max - 2);
  let previous = 0;
  for (let bucket = 0; bucket < max - 2; bucket++) {
    const start = Math.floor(bucket * every) + 1;
    const end = Math.min(Math.floor((bucket + 1) * every) + 1, points.length - 1);
    // The next bucket's mean (the last point, for the last bucket).
    const nextEnd = Math.max(
      end + 1,
      Math.min(Math.floor((bucket + 2) * every) + 1, points.length),
    );
    let meanAt = 0;
    let meanUsd = 0;
    for (let i = end; i < nextEnd; i++) {
      meanAt += point(i).at;
      meanUsd += point(i).usd;
    }
    meanAt /= nextEnd - end;
    meanUsd /= nextEnd - end;
    const a = point(previous);
    let best = start;
    let bestArea = -1;
    for (let i = start; i < end; i++) {
      const p = point(i);
      const area = Math.abs((a.at - meanAt) * (p.usd - a.usd) - (a.at - p.at) * (meanUsd - a.usd));
      if (area > bestArea) {
        bestArea = area;
        best = i;
      }
    }
    kept.push(point(best));
    previous = best;
  }
  kept.push(point(points.length - 1));
  return kept;
}

/** The history as the wire carries it; no source has a bucket's volume yet. */
export function historyOf(
  range: FaircoinHistoryRange,
  points: readonly PricePoint[],
): FaircoinHistory {
  const wire: FaircoinHistoryPoint[] = points.map((p) => ({
    at: new Date(p.at).toISOString(),
    usd: p.usd,
    volumeUsd: null,
  }));
  const last = wire[wire.length - 1];
  return {
    range,
    points: wire,
    hasVolume: wire.some((p) => p.volumeUsd !== null),
    updatedAt: last?.at ?? new Date(0).toISOString(),
  };
}

/**
 * The history ended at the market's current price (`at`, `usd`) when that is newer than its last point,
 * one point dropped at the front to stay within {@link MAX_HISTORY_POINTS}: the chart ends where the header is.
 */
export function endAtCurrent(
  history: FaircoinHistory,
  current: { at: string; usd: number } | null,
): FaircoinHistory {
  if (!current) return history;
  const at = Date.parse(current.at);
  const last = history.points[history.points.length - 1];
  if (!Number.isFinite(at) || !(current.usd > 0) || (last && Date.parse(last.at) >= at))
    return history;
  const points = [
    ...history.points,
    { at: new Date(at).toISOString(), usd: current.usd, volumeUsd: null },
  ];
  if (points.length > MAX_HISTORY_POINTS) points.splice(1, 1);
  return { ...history, points, updatedAt: new Date(at).toISOString() };
}

type HistoryCache = Pick<Cache, 'getOrComputeConfirmed'>;

export interface FaircoinHistoryReaderOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  samples?: Pick<FaircoinPriceSamples, 'since'>;
  cacheFor?: (range: FaircoinHistoryRange) => HistoryCache;
}

const defaultCaches = new Map<FaircoinHistoryRange, HistoryCache>();
function defaultCacheFor(range: FaircoinHistoryRange): HistoryCache {
  let cache = defaultCaches.get(range);
  if (!cache) {
    cache = createCache({
      name: `FaircoinHistory:${range}`,
      ttlSeconds: KEPT_SECONDS,
      staleAfterMs: RANGE_SOURCES[range].freshMs,
    });
    defaultCaches.set(range, cache);
  }
  return cache;
}

/** A reader of FAIR's price history over the shared cache. */
export function createFaircoinHistoryReader({
  fetchImpl = fetch,
  now = Date.now,
  samples = faircoinPriceSamples,
  cacheFor = defaultCacheFor,
}: FaircoinHistoryReaderOptions = {}) {
  async function explorer(period: string): Promise<PricePoint[]> {
    const url = `${EXPLORER_BASE_URL}/api/price/history?period=${period}`;
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`the Explorer's history answered ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_BODY_BYTES) throw new Error("the Explorer's history answered too much");
    return parseHistory(JSON.parse(text));
  }

  async function compute(range: FaircoinHistoryRange): Promise<FaircoinHistory> {
    const source = RANGE_SOURCES[range];
    let points = await explorer(source.period);
    if (range === '1d') {
      const from = source.spanMs === null ? 0 : now() - source.spanMs;
      const ours = await samples.since(from).catch((error: unknown) => {
        logger.warn('[FairCoin] Could not read the price samples', { error });
        return [];
      });
      points = mergeSamples(points, ours, Math.min(points[0]?.at ?? from, from));
    }
    return historyOf(range, downsample(points));
  }

  return {
    /** FAIR's history over `range`, or `null` while the Explorer cannot answer and no earlier copy is kept. */
    async read(range: FaircoinHistoryRange): Promise<FaircoinHistory | null> {
      try {
        return await cacheFor(range).getOrComputeConfirmed(`faircoin:v1:history:${range}`, () =>
          compute(range),
        );
      } catch (error) {
        logger.warn('[FairCoin] Could not read the price history', { error, range });
        return null;
      }
    },
  };
}

export const faircoinHistory = createFaircoinHistoryReader();
