/**
 * The quiet-hours review: the account notes that weigh against somebody are read
 * again before they go stale, so an account that changed stops being held to what
 * it posted a week ago.
 *
 * Leader-gated (`runtime/schedulers.ts`) and bounded on every side: it runs only
 * inside `review.windowUtc`, one batch of `accountsPerTick` per `tickMs`, each
 * statement under a timeout, and it rests, longer each time in a row, after a slow
 * or failed batch. It walks `account_quality_review_due_idx`, and reads `posts`
 * only by account. Off with `QUALITY_STORE=off` or `QUALITY_ACCOUNT_REVIEW=false`.
 */

import { config } from '../../../config';
import { accountsDueForReviewQuery } from '../../../db/quality/accountQualityRepository';
import { isInsideBackfillWindow, parseBackfillWindow } from '../../../scripts/lib/backfillThrottle';
import { describeQueryError } from '../../../utils/describeQueryError';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { refreshAccountNotes } from './accountHistory';
import { QUALITY_STORE_LIMITS } from './limits';
import { Backoff } from './writeBehind';

const { review, accountNotes } = QUALITY_STORE_LIMITS;
const window = parseBackfillWindow(review.windowUtc);

export type ReviewOutcome =
  | 'disabled'
  | 'outside_window'
  | 'resting'
  | 'busy'
  | 'idle'
  | 'reviewed'
  | 'failed';

export class AccountQualityReviewJob {
  private interval: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private readonly backoff = new Backoff();
  /** Accounts whose batch failed: left out so they cannot hold the queue's head all night. */
  private readonly setAside = new Set<string>();

  start(): void {
    if (this.interval || !this.enabled()) return;
    this.interval = setInterval(() => {
      void this.tick();
    }, review.tickMs);
    this.interval.unref?.();
    logger.info('[AccountQualityReviewJob] started', { windowUtc: review.windowUtc });
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = undefined;
  }

  /** Review one batch, if this is the time for it. Never rejects. */
  async tick(now: number = Date.now()): Promise<ReviewOutcome> {
    if (!this.enabled()) return 'disabled';
    if (!isInsideBackfillWindow(window, now)) {
      this.setAside.clear();
      return 'outside_window';
    }
    if (this.backoff.restingForMs(now) > 0) return 'resting';
    if (this.running) return 'busy';
    this.running = true;
    const startedAt = Date.now();
    let batch: string[] = [];
    try {
      const due = await withStatementTimeout(QUALITY_STORE_LIMITS.statementTimeoutMs, (tx) =>
        accountsDueForReviewQuery(
          {
            reviewedBefore: new Date(now - accountNotes.reviewAfterMs),
            limit: review.accountsPerTick,
            excluding: [...this.setAside],
          },
          tx,
        ),
      );
      batch = due.map((row) => row.oxyUserId);
      if (batch.length === 0) return 'idle';
      await refreshAccountNotes(batch);
      if (Date.now() - startedAt > review.slowMs) this.backoff.struggled(now);
      else this.backoff.recovered();
      metrics.incrementCounter('quality_account_review_total', batch.length, {
        outcome: 'reviewed',
      });
      return 'reviewed';
    } catch (error) {
      this.backoff.struggled(now);
      for (const oxyUserId of batch) {
        if (this.setAside.size < review.maxSetAside) this.setAside.add(oxyUserId);
      }
      metrics.incrementCounter('quality_account_review_total', batch.length, { outcome: 'failed' });
      logger.warn('[AccountQualityReviewJob] batch failed; resting', {
        accounts: batch.length,
        ...describeQueryError(error),
      });
      return 'failed';
    } finally {
      this.running = false;
    }
  }

  private enabled(): boolean {
    return config.quality.store !== 'off' && config.quality.accountReview;
  }
}

export const accountQualityReviewJob = new AccountQualityReviewJob();
