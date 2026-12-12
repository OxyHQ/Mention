/**
 * The one reader of the FairCoin Explorer: on the scheduler leader, every
 * {@link MARKET_REFRESH_MS} it reads FairCoin's market into the shared cache (so a
 * request finds it fresh and never asks the Explorer itself) and, when what a
 * reader sees changed, tells the clients that show it (`faircoin:updated` on the
 * public namespace, a notice: they read the cached market again). Each read's
 * price is also kept as a sample (`faircoinPriceSamples.ts`), at most one a
 * minute, so a day's chart is finer than the Explorer's history.
 */

import type { FaircoinMarket } from '@mention/shared-types';
import { emitFaircoinUpdated } from '../../utils/socket';
import { logger } from '../../utils/logger';
import { faircoinMarket, MARKET_REFRESH_MS } from './faircoinMarket';
import { type FaircoinPriceSamples, faircoinPriceSamples } from './faircoinPriceSamples';

/** What a reader of the market sees: a change of anything else (the block height, every two minutes) is no news. */
export function faircoinMarketShown(market: FaircoinMarket): string {
  return JSON.stringify([
    market.price,
    market.change24h,
    market.marketCapUsd,
    market.volume24hUsd,
    market.liquidityUsd,
    market.circulatingSupply,
  ]);
}

export interface FaircoinMarketWatcherOptions {
  market?: Pick<typeof faircoinMarket, 'refresh'>;
  notify?: (updatedAt: string) => void;
  samples?: Pick<FaircoinPriceSamples, 'record'>;
  now?: () => number;
}

export function createFaircoinMarketWatcher({
  market = faircoinMarket,
  notify = emitFaircoinUpdated,
  samples = faircoinPriceSamples,
  now = Date.now,
}: FaircoinMarketWatcherOptions = {}) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let shown: string | null = null;
  let inFlight: Promise<void> | null = null;

  /** One read: the market cached, and the clients told when what they see changed. */
  async function runOnce(): Promise<void> {
    inFlight ??= market
      .refresh()
      .then(async (next) => {
        const seen = faircoinMarketShown(next);
        if (seen !== shown) {
          shown = seen;
          notify(next.updatedAt);
        }
        // The time of the read, not the Explorer's: a price that holds still is still a sample.
        await samples.record(now(), next.price.USD);
      })
      .catch((error: unknown) => {
        logger.warn('[FairCoin] The watcher could not read the Explorer', { error });
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  return {
    runOnce,
    /** Leader-gated by design: called only from `startSchedulers()`. */
    start(): void {
      if (timer) return;
      void runOnce();
      timer = setInterval(() => void runOnce(), MARKET_REFRESH_MS);
      timer.unref?.();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export const faircoinMarketWatcher = createFaircoinMarketWatcher();
