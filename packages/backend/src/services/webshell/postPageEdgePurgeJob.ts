/**
 * The BullMQ processor for `post-page-edge-purge` (`queue/workers.ts`).
 *
 * Kept apart from `postPageEdgePurge.ts` so the modules that purge after a
 * write (deletion, moderation, edits) do not import the author sweep, and with
 * it the Oxy profile reads. Federated-media tag purges share the queue
 * (`services/media/mediaEdgePurge.ts`), and with it these retries and this
 * give-up line.
 *
 * GIVING UP is decided here, once: on the last attempt, or at once for an
 * error no retry can change (a revoked or expired token), the purge is logged
 * as `POST_PAGE_PURGE_GAVE_UP_LOG`, which the CloudWatch alarm watches. Every
 * earlier failure (a 429, a 5xx, a timeout) is left to BullMQ's backoff: the job
 * stays in Redis and is retried, 8 attempts for a post page, 15 (about a day)
 * for media.
 *
 * PACING: a call to a Free-plan zone waits for a place in the fleet-wide budget
 * (`freePlanPurgeBudget.ts`) before it is made.
 */
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import type { PostPageEdgePurgeJobData } from '../../queue/types';
import { CloudflarePurgeRejectedError } from './cloudflarePurgeClient';
import {
  postPagePurgeTargets,
  recordPostPagePurgeFailure,
  runPostPagePurge,
} from './postPageEdgePurge';
import { isFreePlanZone, reserveFreePlanPurges } from './freePlanPurgeBudget';
import { runAuthorPostPagePurge } from './authorPostPagePurge';
import { runProfilePagePurge } from './profilePageEdgePurge';
import { runMediaEdgePurge } from '../media/mediaEdgePurge';
import { logger } from '../../utils/logger';

/** How many of this job's Cloudflare calls go to a Free-plan zone. */
function freePlanCalls(data: PostPageEdgePurgeJobData): number {
  if (data.kind === 'media') return isFreePlanZone(data.zoneId) ? 1 : 0;
  if (data.kind === 'posts' || data.kind === 'profiles') {
    return postPagePurgeTargets().filter((target) => isFreePlanZone(target.zoneId)).length;
  }
  return 0; // An author check queues `posts` jobs; it calls Cloudflare itself never.
}

export async function processPostPageEdgePurgeJob(
  job: Job<PostPageEdgePurgeJobData>,
  token?: string,
): Promise<void> {
  const data = job.data;
  // Free-plan zones share 5 calls a minute per account: wait for a place in the
  // fleet-wide budget first. Waiting is not failing, so it spends no attempt.
  if (token) {
    const waitMs = await reserveFreePlanPurges(freePlanCalls(data));
    if (waitMs > 0) {
      await job.moveToDelayed(Date.now() + waitMs, token);
      throw new DelayedError();
    }
  }
  try {
    if (data.kind === 'posts') {
      await runPostPagePurge(data.postIds, data.reason);
      return;
    }
    if (data.kind === 'profiles') {
      await runProfilePagePurge(data.handles, data.reason);
      return;
    }
    if (data.kind === 'media') {
      await runMediaEdgePurge(data.zoneId, data.tags, data.reason);
      return;
    }
    const { swept } = await runAuthorPostPagePurge(data.oxyUserId);
    if (swept > 0)
      logger.info('[EdgePurge] swept the post pages of a hidden author', { posts: swept });
  } catch (error) {
    const permanent = error instanceof CloudflarePurgeRejectedError;
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    if (permanent || lastAttempt) {
      recordPostPagePurgeFailure(
        data.kind === 'author' ? 'author_check' : data.reason,
        'purge',
        data.kind === 'posts'
          ? data.postIds.length
          : data.kind === 'profiles'
            ? data.handles.length
            : 0,
        error,
        data.kind === 'media' ? { tags: data.tags.length } : {},
      );
    }
    if (permanent) throw new UnrecoverableError((error as Error).message);
    throw error;
  }
}
