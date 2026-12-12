/**
 * Drains `clarity_observation_deletions`: asks Clarity to forget each observation Mention no longer holds (a federated
 * card whose post was deleted, or which an edit replaced), and removes it from the queue once Clarity answered.
 *
 * Operational invariants (mirror the other schedulers):
 *  - Started ONLY by `startSchedulers()` on the elected leader, so one task drains the queue.
 *  - Each tick tries at most {@link DELETION_BATCH} queued observations, the fewest tries first, so one that keeps
 *    failing never blocks the rest; a failure stays queued with one more try counted, and is tried again.
 *  - `DELETE /v1/documents/observations/:id` answers 204 even for one already gone, so a retry is always safe.
 *  - Re-entrancy guarded, and the timer is unref'd.
 */
import type { ClarityClient } from '@clarity.surf/sdk' with { 'resolution-mode': 'import' };
import {
  dueObservationDeletions,
  retryObservationDeletions,
  settleObservationDeletions,
} from '../../db/posts/clarityObservationDeletions';
import { getClarityClient } from '../../utils/clarityClient';
import { logger } from '../../utils/logger';

/** A minute: a deleted post's card leaves Clarity within one. */
export const DELETION_INTERVAL_MS = 60 * 1000;
/** Observations one tick tries. */
export const DELETION_BATCH = 100;

export class ClarityObservationDeletionJob {
  private interval: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly deps: {
      client: () => Promise<Pick<ClarityClient, 'deleteObservation'>>;
      due: typeof dueObservationDeletions;
      settle: typeof settleObservationDeletions;
      retry: typeof retryObservationDeletions;
    } = {
      client: getClarityClient,
      due: dueObservationDeletions,
      settle: settleObservationDeletions,
      retry: retryObservationDeletions,
    },
  ) {}

  /** Start the leader-gated tick. Idempotent. */
  start(): void {
    if (this.interval) return;
    this.interval = setInterval(() => {
      void this.runOnce();
    }, DELETION_INTERVAL_MS);
    this.interval.unref?.();
    logger.info('[ClarityObservationDeletionJob] started (leader-gated)');
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  /** Try one batch. Never throws; how many Clarity forgot, for the tests. */
  async runOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const due = await this.deps.due(DELETION_BATCH);
      if (due.length === 0) return 0;
      const clarity = await this.deps.client();
      const settled: string[] = [];
      const failed: string[] = [];
      for (const observationId of due) {
        try {
          await clarity.deleteObservation(observationId);
          settled.push(observationId);
        } catch {
          failed.push(observationId);
        }
      }
      await this.deps.settle(settled);
      await this.deps.retry(failed);
      if (failed.length > 0) {
        logger.warn(
          '[ClarityObservationDeletionJob] Clarity did not forget some observations; they stay queued',
          {
            settled: settled.length,
            failed: failed.length,
          },
        );
      }
      return settled.length;
    } catch (error) {
      logger.error('[ClarityObservationDeletionJob] run failed', error);
      return 0;
    } finally {
      this.running = false;
    }
  }
}

export const clarityObservationDeletionJob = new ClarityObservationDeletionJob();
