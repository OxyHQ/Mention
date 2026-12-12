/**
 * FairCoin's market, for the `$FAIR` page and the right rail's price widget: the FairCoin Explorer's
 * public API (`explorer.fairco.in`, the source FAIRWallet and Peable read), read here and never by a
 * client.
 *
 *   GET /api/price  -> { price, change24h, volume24h, liquidityUsd, marketCapUsd, source, updatedAt }
 *                      (USD per FAIR; `change24h` in percent, `-3.25` is 3.25 % down; FAIRWallet's price.ts)
 *   GET /api/stats?network=mainnet
 *                   -> { stats: { blockHeight, circulatingSupply, totalSupply, masternodeCount, … } }
 *                      (FAIRWallet's market.ts, Peable's explorer.ts)
 *
 * The Explorer publishes USD only. EUR, the other display currency an Oxy account can choose, is
 * crossed through the European Central Bank's daily reference rate, as Peable crosses it
 * (`services/faircoin/quote.ts`); without a fresh rate the EUR price is `null` and the reader sees USD.
 *
 * Both are kept in the shared cache (`utils/cache.ts`): the market a minute ({@link MARKET_FRESH_MS}), the
 * rate an hour; the last good copy is served while a refresh fails, so an Explorer outage leaves the page as
 * it was. One task reads the Explorer: the scheduler leader's watcher (`faircoinMarketWatcher.ts`) refreshes
 * the cached market every {@link MARKET_REFRESH_MS}, inside its minute, and tells the clients that show it
 * when it changed; a request only reads the Explorer itself when no refresh has (Redis down, a cold start).
 */

import type { FaircoinMarket } from '@mention/shared-types';
import { type Cache, createCache } from '../../utils/cache';
import { logger } from '../../utils/logger';

export const EXPLORER_BASE_URL = 'https://explorer.fairco.in';
export const ECB_DAILY_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';

/** How long the market is served as it is: every reader within a minute costs one Explorer read. */
export const MARKET_FRESH_MS = 60_000;
/** How often the watcher reads the Explorer: inside the minute, so a request finds the market fresh. */
export const MARKET_REFRESH_MS = 45_000;
/** The ECB sets its rates once a working day. */
const RATE_FRESH_MS = 60 * 60_000;
/** A reference rate older than this (a weekend plus the Easter holidays) is not used. */
export const REFERENCE_RATE_MAX_AGE_MS = 5 * 24 * 60 * 60_000;
/** How long a last good copy is kept to be served while the sources fail. */
const KEPT_SECONDS = 6 * 24 * 60 * 60;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_BODY_BYTES = 256 * 1024;

interface PriceReading {
  usd: number;
  change24h: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  marketCapUsd: number | null;
  updatedAt: string;
}

interface StatsReading {
  blockHeight: number;
  circulatingSupply: number;
  totalSupply: number | null;
  masternodeCount: number | null;
}

interface RateReading {
  usdPerEur: number;
  observedAt: number;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** The Explorer's `/api/price` body, or an error when it carries no positive price or no time. */
export function parsePrice(body: unknown): PriceReading {
  const price = record(body);
  const usd = finite(price.price);
  const updated = typeof price.updatedAt === 'string' ? Date.parse(price.updatedAt) : Number.NaN;
  if (usd === null || usd <= 0) throw new Error('the FairCoin price is not a positive number');
  if (!Number.isFinite(updated)) throw new Error('the FairCoin price has no time');
  return {
    usd,
    change24h: finite(price.change24h),
    volume24hUsd: finite(price.volume24h),
    liquidityUsd: finite(price.liquidityUsd),
    marketCapUsd: finite(price.marketCapUsd),
    updatedAt: new Date(updated).toISOString(),
  };
}

/** The Explorer's `/api/stats` body, or an error when its height or circulating supply is missing. */
export function parseStats(body: unknown): StatsReading {
  const stats = record(record(body).stats);
  const blockHeight = finite(stats.blockHeight);
  const circulatingSupply = finite(stats.circulatingSupply);
  if (blockHeight === null || circulatingSupply === null) {
    throw new Error('the FairCoin stats carry no height or supply');
  }
  return {
    blockHeight,
    circulatingSupply,
    totalSupply: finite(stats.totalSupply),
    masternodeCount: finite(stats.masternodeCount),
  };
}

/** The ECB's daily XML (`<Cube time='YYYY-MM-DD'>`, `<Cube currency='USD' rate='1.1224'/>`): USD per EUR. */
export function parseReferenceRate(xml: string): RateReading {
  const date = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  const rate = Number(/<Cube\s+currency=['"]USD['"]\s+rate=['"]([0-9.]+)['"]/.exec(xml)?.[1]);
  if (!date || !Number.isFinite(rate) || rate <= 0)
    throw new Error('the ECB rates carry no USD rate');
  // The rates are set at 16:00 CET for the day they name.
  return { usdPerEur: rate, observedAt: Date.parse(`${date}T15:00:00Z`) };
}

/** The market from its three readings; EUR only with a rate at most {@link REFERENCE_RATE_MAX_AGE_MS} old. */
export function marketOf(
  price: PriceReading,
  stats: StatsReading | null,
  rate: RateReading | null,
  now: number,
): FaircoinMarket {
  const eur =
    rate && now - rate.observedAt <= REFERENCE_RATE_MAX_AGE_MS ? price.usd / rate.usdPerEur : null;
  const supply = stats?.circulatingSupply ?? null;
  return {
    symbol: 'FAIR',
    name: 'FairCoin',
    price: { USD: price.usd, EUR: eur },
    change24h: price.change24h,
    // The Explorer has no market cap of its own yet: the price times the coins in circulation.
    marketCapUsd: price.marketCapUsd ?? (supply === null ? null : price.usd * supply),
    volume24hUsd: price.volume24hUsd,
    liquidityUsd: price.liquidityUsd,
    circulatingSupply: supply,
    totalSupply: stats?.totalSupply ?? null,
    blockHeight: stats?.blockHeight ?? null,
    masternodeCount: stats?.masternodeCount ?? null,
    updatedAt: price.updatedAt,
  };
}

const MARKET_KEY = 'faircoin:v1:market';

type MarketCache = Pick<Cache, 'getOrComputeConfirmed' | 'set'>;

export interface FaircoinMarketReaderOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  marketCache?: MarketCache;
  rateCache?: MarketCache;
}

/** A reader of FairCoin's market over the shared cache. */
export function createFaircoinMarketReader({
  fetchImpl = fetch,
  now = Date.now,
  marketCache = createCache({
    name: 'FaircoinMarket',
    ttlSeconds: KEPT_SECONDS,
    staleAfterMs: MARKET_FRESH_MS,
  }),
  rateCache = createCache({
    name: 'FaircoinEurRate',
    ttlSeconds: KEPT_SECONDS,
    staleAfterMs: RATE_FRESH_MS,
  }),
}: FaircoinMarketReaderOptions = {}) {
  async function body(url: string, accept: string): Promise<string> {
    const response = await fetchImpl(url, {
      headers: { Accept: accept },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_BODY_BYTES) throw new Error(`${new URL(url).host} answered too much`);
    return text;
  }

  /** The ECB's rate, or `null` when it was never read: the market is then in USD alone. */
  async function rate(): Promise<RateReading | null> {
    try {
      return await rateCache.getOrComputeConfirmed('faircoin:v1:usd-per-eur', async () =>
        parseReferenceRate(await body(ECB_DAILY_URL, 'application/xml')),
      );
    } catch (error) {
      logger.warn('[FairCoin] Could not read the EUR rate', { error });
      return null;
    }
  }

  async function compute(): Promise<FaircoinMarket> {
    const [price, stats, eur] = await Promise.all([
      body(`${EXPLORER_BASE_URL}/api/price`, 'application/json').then((text) =>
        parsePrice(JSON.parse(text)),
      ),
      body(`${EXPLORER_BASE_URL}/api/stats?network=mainnet`, 'application/json')
        .then((text) => parseStats(JSON.parse(text)))
        .catch((error: unknown) => {
          logger.warn('[FairCoin] Could not read the stats', { error });
          return null;
        }),
      rate(),
    ]);
    return marketOf(price, stats, eur, now());
  }

  return {
    /** FairCoin's market, or `null` while the Explorer cannot price FAIR and no earlier copy is kept. */
    async read(): Promise<FaircoinMarket | null> {
      try {
        return await marketCache.getOrComputeConfirmed(MARKET_KEY, compute);
      } catch (error) {
        logger.warn('[FairCoin] Could not read the market', { error });
        return null;
      }
    },
    /** Reads the Explorer now and keeps what it says as the cached market (the watcher's read); throws when it cannot. */
    async refresh(): Promise<FaircoinMarket> {
      const market = await compute();
      await marketCache.set(MARKET_KEY, market);
      return market;
    },
  };
}

export const faircoinMarket = createFaircoinMarketReader();
