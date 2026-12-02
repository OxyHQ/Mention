/**
 * The inbox WITHOUT a queue: the engine processes an activity it could not
 * enqueue (no Redis, a failed enqueue, no activity id) after answering 202, and
 * a failure is otherwise the end of it. A `Delete` is not allowed to end there:
 * its origin will not send it again.
 */

import { logger } from '../utils/logger';
import { withRedisDeadline } from '../utils/redisHelpers';
import {
  compactRemovalJob,
  fitsRemovalRetry,
  isRemovalActivity,
  removalRetry,
} from './inboxRemoval';
import { enqueueInboxActivity } from './producers';
import type { InboxJobData } from './types';

/** Removals waiting in memory at once; past this a failure is only reported. */
export const MAX_PENDING_INLINE_REMOVALS = 1_000;

let pending = 0;

type ApplyInboxJob = (job: InboxJobData) => Promise<void>;

/**
 * Process `job`. A removal that fails in a way worth waiting out
 * (`queue/inboxRemoval`) is handed to the queue if that has come back, and
 * otherwise retried in memory on the same schedule — lost only by a restart.
 * Every other failure is thrown to the caller, as before.
 */
export async function processInboxInline(
  job: InboxJobData,
  apply: ApplyInboxJob,
  attempt = 0,
): Promise<void> {
  try {
    await apply(job);
  } catch (error) {
    const compact = isRemovalActivity(job.activity) ? compactRemovalJob(job) : null;
    const retry = compact ? removalRetry(error, attempt) : null;
    if (
      !compact ||
      !retry ||
      !fitsRemovalRetry(compact) ||
      pending >= MAX_PENDING_INLINE_REMOVALS
    ) {
      throw error;
    }
    logger.warn('[Queue] inline removal failed; retrying', { attempt: attempt + 1, error });
    pending += 1;
    const timer = setTimeout(() => {
      pending -= 1;
      void retryInline(compact, apply, attempt + 1);
    }, retry.delayMs);
    timer.unref?.();
  }
}

async function retryInline(
  job: InboxJobData,
  apply: ApplyInboxJob,
  attempt: number,
): Promise<void> {
  try {
    // A disconnected queue holds a command until it reconnects: not waited for.
    if (await withRedisDeadline(() => enqueueInboxActivity(job))) return;
  } catch (error) {
    logger.debug('[Queue] inline removal still cannot be queued', { error });
  }
  await processInboxInline(job, apply, attempt).catch((error) => {
    logger.error('[Queue] inline removal given up', { error });
  });
}
