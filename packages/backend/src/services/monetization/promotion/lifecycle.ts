/**
 * The upkeep of pots: an abandoned checkout is cancelled.
 *
 * A pot needs no settling. It stops delivering by itself when less than one
 * impression price is left, and nothing is refunded. `settlePromotions` is one
 * pass; {@link PromotionLifecycleJob} only decides when it runs.
 */

import { MtnConfig } from '@mention/shared-types';
import { expirePendingContributions } from '../../../db/promotions/potRepository';
import { logger } from '../../../utils/logger';

/** How long a contribution may wait for its payment before it is given up. */
export const PENDING_PAYMENT_TTL_MS = 60 * 60 * 1000;

/** How often the job runs. */
export const PROMOTION_SETTLE_INTERVAL_MS = 5 * 60 * 1000;

/** One pass. Idempotent: a second pass over the same state changes nothing. */
export async function settlePromotions(now: Date): Promise<{ expired: number }> {
  return {
    expired: await expirePendingContributions(new Date(now.getTime() - PENDING_PAYMENT_TTL_MS)),
  };
}

/** Runs {@link settlePromotions} on the elected leader only, and only while the feature is on. */
export class PromotionLifecycleJob {
  private interval: ReturnType<typeof setInterval> | null = null;
  private running = false;

  start(): void {
    if (this.interval) return;
    this.interval = setInterval(() => void this.tick(), PROMOTION_SETTLE_INTERVAL_MS);
    this.interval.unref?.();
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  /** One guarded pass: off, overlapping, or failing never throws into the timer. */
  async tick(now: Date = new Date()): Promise<{ expired: number } | null> {
    if (!MtnConfig.promotion.enabled || this.running) return null;
    this.running = true;
    try {
      const result = await settlePromotions(now);
      if (result.expired > 0) {
        logger.info('[PromotionLifecycle] settled', { expired: result.expired });
      }
      return result;
    } catch (error) {
      logger.warn('[PromotionLifecycle] settle failed', { error });
      return null;
    } finally {
      this.running = false;
    }
  }
}

export const promotionLifecycleJob = new PromotionLifecycleJob();
