/**
 * Our own samples of FAIR's price: each market the watcher reads (every 45 s, on the scheduler leader) leaves
 * its USD price and time here, at most one a minute, kept two days, so a day's chart is finer than the
 * Explorer's five-minute history (`faircoinHistory.ts`).
 *
 * A Redis sorted set (`faircoin:v1:price-samples`, scored by the time, each member `<time>:<price>`), trimmed
 * to two days on each write and expiring two days after the last one: no table, nothing to migrate. Redis
 * down, a sample is not kept and a read finds none; neither ever throws for it.
 */

import { logger } from '../../utils/logger';
import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';
import type { PricePoint } from './faircoinHistory';

const SAMPLES_KEY = 'faircoin:v1:price-samples';
/** How long a sample is kept. */
export const SAMPLES_KEPT_MS = 48 * 60 * 60_000;
/** The closest two samples are. */
export const SAMPLE_EVERY_MS = 60_000;

export interface FaircoinPriceSamples {
  /** Keeps the price at `at` (epoch ms) unless one was kept less than a minute before. Never throws. */
  record(at: number, usd: number): Promise<void>;
  /** The samples from `from` (epoch ms) on, oldest first; none when they cannot be read. */
  since(from: number): Promise<PricePoint[]>;
}

/** A sample's member (`<time>:<price>`), and back. */
export const sampleMember = (point: PricePoint): string => `${point.at}:${point.usd}`;
export function parseSampleMember(member: string): PricePoint | null {
  const [at, usd] = member.split(':').map(Number);
  return Number.isFinite(at) && Number.isFinite(usd) && (usd as number) > 0
    ? { at: at as number, usd: usd as number }
    : null;
}

export function createFaircoinPriceSamples(client = getRedisClient): FaircoinPriceSamples {
  let lastKept = Number.NEGATIVE_INFINITY;
  return {
    async record(at, usd) {
      if (!Number.isFinite(at) || !(usd > 0) || at - lastKept < SAMPLE_EVERY_MS) return;
      const redis = client();
      try {
        const kept = await withRedisFallback(
          redis,
          async () => {
            // A pipeline, never a MULTI (`utils/redisHelpers.ts`).
            await redis
              .multi()
              .zAdd(SAMPLES_KEY, { score: at, value: sampleMember({ at, usd }) })
              .zRemRangeByScore(SAMPLES_KEY, '-inf', at - SAMPLES_KEPT_MS)
              .expire(SAMPLES_KEY, Math.ceil(SAMPLES_KEPT_MS / 1000))
              .execAsPipeline();
            return true;
          },
          false,
          'faircoin:price-samples',
        );
        if (kept) lastKept = at;
      } catch (error) {
        logger.warn('[FairCoin] Could not keep a price sample', { error: String(error) });
      }
    },
    async since(from) {
      const redis = client();
      try {
        const members = await withRedisFallback(
          redis,
          () => redis.zRangeByScore(SAMPLES_KEY, from, '+inf'),
          [] as string[],
          'faircoin:price-samples',
        );
        return members
          .map(parseSampleMember)
          .filter((p): p is PricePoint => p !== null)
          .sort((a, b) => a.at - b.at);
      } catch (error) {
        logger.warn('[FairCoin] Could not read the price samples', { error: String(error) });
        return [];
      }
    },
  };
}

export const faircoinPriceSamples = createFaircoinPriceSamples();
