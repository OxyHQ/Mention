import { DeliveryAuthorizationDeniedError } from '@oxy.so/federation/node';
import { Worker, type Job, UnrecoverableError, DelayedError } from 'bullmq';
import { getQueueConnection, isQueueEnabled, closeQueueConnection } from './connection';
import { closeQueues, getDeliveryQueue, getInboxQueue } from './queues';
import { settlePayload } from './capacity';
import { withShortFailures } from './jobError';
import { startQueueMetrics, stopQueueMetrics } from './queueMetrics';
import {
  FEDERATION_INBOX_QUEUE,
  FEDERATION_DELIVERY_QUEUE,
  FEDERATION_PERIODIC_QUEUE,
  FEDERATION_SHARING_CLEANUP_QUEUE,
  INSTAGRAM_GRAPH_SYNC_QUEUE,
  INSTAGRAM_GRAPH_SYNC_WORKER_CONCURRENCY,
  INSTAGRAM_GRAPH_SYNC_LOCK_DURATION_MS,
  MEDIA_METADATA_ENRICH_QUEUE,
  SUBSCRIBER_NOTIFICATION_QUEUE,
  SUBSCRIBER_NOTIFICATION_WORKER_CONCURRENCY,
  ACCOUNT_ERASURE_QUEUE,
  ACCOUNT_ERASURE_WORKER_CONCURRENCY,
  INBOX_WORKER_CONCURRENCY,
  DELIVERY_WORKER_CONCURRENCY,
  PERIODIC_WORKER_CONCURRENCY,
  SHARING_CLEANUP_WORKER_CONCURRENCY,
  MEDIA_METADATA_ENRICH_WORKER_CONCURRENCY,
  DELIVERY_BACKOFF_INTERVALS_MS,
  DELIVERY_BACKOFF_STRATEGY,
  POST_PAGE_EDGE_PURGE_QUEUE,
  POST_PAGE_EDGE_PURGE_WORKER_CONCURRENCY,
  POST_PAGE_EDGE_PURGE_RATE_MAX,
  POST_PAGE_EDGE_PURGE_RATE_DURATION_MS,
  FEDERATION_FOLLOW_SYNC_QUEUE,
  FOLLOW_SYNC_WORKER_CONCURRENCY,
  FOLLOW_SYNC_BACKOFF_BASE_MS,
  FOLLOW_SYNC_BACKOFF_MAX_MS,
  FOLLOW_SYNC_THROTTLED_WAIT_MS,
  FOLLOW_SYNC_RATE_MAX,
  FOLLOW_SYNC_RATE_DURATION_MS,
  ATPROTO_REPO_WRITES_QUEUE,
  ATPROTO_REPO_WRITES_WORKER_CONCURRENCY,
} from './constants';
import type {
  InboxJobData,
  DeliveryJobData,
  PeriodicJobData,
  PeriodicTaskName,
  SharingCleanupJobData,
  InstagramGraphSyncJobData,
  MediaMetadataEnrichJobData,
  AccountErasureJobData,
  SubscriberNotificationJobData,
  PostPageEdgePurgeJobData,
  FollowSyncJobData,
  AtprotoRepoWriteJobData,
} from './types';
import { runSubscriberNotificationJob } from '../services/notifications/subscriberNotifications';
import { logger } from '../utils/logger';
import { activityPubConnector } from '../connectors/activitypub/ActivityPubConnector';
import { recordInboxDelivery } from '../connectors/activitypub/followedPollSchedule';
import { deferFailedRemoval, isRemovalActivity } from './inboxRemoval';
import { federationJobScheduler } from '../services/federation/FederationJobScheduler';
import { runSharingCleanup } from '../connectors/activitypub/sharingCleanup.service';
import { instagramGraphConnector } from '../connectors/instagram/InstagramGraphConnector';
import { atprotoConnector } from '../connectors/atproto/AtprotoConnector';
import {
  MediaMetadataPendingError,
  processMediaMetadataEnrichJob,
} from '../services/media/mediaMetadataEnrichJob';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { processAccountErasure } from '../services/accounts/accountErasure/AccountErasureService';
import { findErasedAccountUsernames } from '../db/accountErasures/accountErasureRepository';
import { processPostPageEdgePurgeJob } from '../services/webshell/postPageEdgePurgeJob';
import { isPostPageEdgePurgeEnabled } from '../services/webshell/postPageEdgePurge';
import { convergeFollowPair } from '../services/federation/followSync/converge';
import {
  FollowSyncDeferredError,
  followSyncErrorReason,
  isOxyRateLimited,
  oxyRetryAfterMs,
} from '../services/federation/followSync/errors';
import { config } from '../config';

/**
 * BullMQ consumers (workers) for the federation queues.
 *
 * Worker placement (documented decision):
 * - The INBOX and DELIVERY workers run on EVERY backend process. Every task
 *   receives inbound AP POSTs and originates outbound deliveries, so processing
 *   throughput should scale with the fleet. BullMQ guarantees each job is
 *   delivered to exactly one worker, so running workers everywhere is safe.
 * - The PERIODIC worker also runs on every process, but the repeatable-job
 *   SCHEDULES are registered ONLY by the elected leader (see
 *   FederationJobScheduler). A repeatable job materializes exactly one delayed
 *   job per interval; any worker may consume it, and concurrency is pinned to 1
 *   so a periodic task never overlaps itself across the fleet.
 *
 * Workers are started once per process (guarded) and closed on shutdown.
 */

let inboxWorker: Worker<InboxJobData> | null = null;
let deliveryWorker: Worker<DeliveryJobData> | null = null;
let periodicWorker: Worker<PeriodicJobData> | null = null;
let sharingCleanupWorker: Worker<SharingCleanupJobData> | null = null;
let instagramGraphSyncWorker: Worker<InstagramGraphSyncJobData> | null = null;
let mediaMetadataEnrichWorker: Worker<MediaMetadataEnrichJobData> | null = null;
let accountErasureWorker: Worker<AccountErasureJobData> | null = null;
let subscriberNotificationWorker: Worker<SubscriberNotificationJobData> | null = null;
let postPageEdgePurgeWorker: Worker<PostPageEdgePurgeJobData> | null = null;
let followSyncWorker: Worker<FollowSyncJobData> | null = null;
let atprotoRepoWritesWorker: Worker<AtprotoRepoWriteJobData> | null = null;
let workersStarted = false;

/**
 * Custom backoff strategy for delivery retries. Returns the delay (ms) before
 * the next attempt, indexed into {@link DELIVERY_BACKOFF_INTERVALS_MS} so the
 * retry cadence matches the table-backed delivery queue's 6 tiers exactly.
 *
 * `attemptsMade` is the number of attempts already made (1 after the first
 * failure). Tier index is therefore `attemptsMade - 1`. A negative or
 * out-of-range index clamps to the array bounds as a safe floor/ceiling.
 */
function deliveryBackoff(attemptsMade: number): number {
  const lastIndex = DELIVERY_BACKOFF_INTERVALS_MS.length - 1;
  const index = Math.min(Math.max(attemptsMade - 1, 0), lastIndex);
  return DELIVERY_BACKOFF_INTERVALS_MS[index];
}

/** A finished job let go of its data (`queue/capacity`); it cannot run again. */
const STRIPPED_JOB = 'The job no longer holds its data';

/** The longest id kept of a finished job whose data is let go. */
const STRIPPED_ID_MAX_CHARS = 200;

const short = (value: unknown): string | undefined =>
  typeof value === 'string' ? value.slice(0, STRIPPED_ID_MAX_CHARS) : undefined;

/**
 * Once a job with large data is finished, give its share of the queue's payload
 * budget back; under enforced capacity, keep only enough of it to recognise it.
 */
function releasePayloadWhenFinished<Data>(
  worker: Worker<Data>,
  queue: () => Parameters<typeof settlePayload>[0] | null,
  summary: (data: Data) => Record<string, unknown>,
): void {
  const release = (job: Job<Data> | undefined): void => {
    const held = queue();
    if (!held || !job?.id) return;
    settlePayload(held, job.id, summary(job.data)).catch((error: unknown) => {
      logger.debug('[Queue] payload budget left to the next recount', { error });
    });
  };
  worker.on('completed', release);
  // Also fired by an attempt that will be retried, which keeps its data.
  worker.on('failed', release);
}

/**
 * Process one inbound activity. Delegates to the existing
 * `activityPubConnector.processInboxActivity`.
 *
 * Exported for unit testing — the BullMQ Worker is constructed with this as its
 * processor, so testing it directly avoids needing a live Redis connection.
 */
export async function processInboxJob(job: Job<InboxJobData>, token?: string): Promise<void> {
  if (job.data.stripped) throw new UnrecoverableError(STRIPPED_JOB);
  const { activity, verifiedActorUri } = job.data;
  try {
    await activityPubConnector.processInboxActivity(activity, verifiedActorUri);
  } catch (error) {
    // Some failures of a removal are waited out (`queue/inboxRemoval`).
    if (isRemovalActivity(activity)) return deferFailedRemoval(job, token, error);
    throw error;
  }
  // Evidence that push delivers from this account, which the followed outbox
  // sync waits for before reading it less often.
  await recordInboxDelivery(activity.type, verifiedActorUri);
}

/**
 * The sender's handle, from Oxy, or from the erasure ledger when Oxy no longer
 * resolves the account.
 *
 * The second source exists for one case: the `Delete` activities an account
 * erasure queues (`services/accountErasure`). Oxy has deleted the account by the
 * time they are delivered, so `getUserById` fails, yet the Delete must still be
 * signed under the actor's key id, which is minted from the handle. The ledger
 * keeps the handle for that window only. Every other sender resolves from Oxy
 * exactly as before; an Oxy error for a sender the ledger does not know is
 * rethrown so the job retries, as it always did.
 */
export async function resolveSenderUsername(senderOxyUserId: string): Promise<string | null> {
  let lookupError: unknown = null;
  try {
    const user = await getServiceOxyClient().users.get(senderOxyUserId);
    if (user?.username) return user.username;
  } catch (error) {
    lookupError = error;
  }
  const erased = await findErasedAccountUsernames([senderOxyUserId]);
  const username = erased.get(senderOxyUserId);
  if (username) return username;
  if (lookupError !== null) throw lookupError;
  return null;
}

/**
 * Process one outbound delivery. Resolves the sender's username from the Oxy
 * client, signs + POSTs via `activityPubConnector.deliverActivity`, and throws on
 * a soft failure so BullMQ retries with the custom backoff. A missing sender is
 * a PERMANENT failure (UnrecoverableError) — no retry.
 *
 * Exported for unit testing (see {@link processInboxJob}).
 */
export async function processDeliveryJob(job: Job<DeliveryJobData>): Promise<void> {
  if (job.data.stripped) throw new UnrecoverableError(STRIPPED_JOB);
  const { activityJson, targetInbox, senderOxyUserId } = job.data;

  // The sender's username is needed to load the signing key. Uses the
  // service-authed Oxy client — the process-wide request-auth client is
  // unauthenticated and reserved for validating incoming request tokens
  // (`oxy.auth()`), so resolving a user on it returns nothing.
  const username = await resolveSenderUsername(senderOxyUserId);
  if (!username) {
    logger.warn('[FedDeliver] sender not found; dropping delivery');
    throw new UnrecoverableError('Sender user not found');
  }

  let delivered: boolean;
  try {
    delivered = await activityPubConnector.deliverActivity(
      activityJson,
      targetInbox,
      senderOxyUserId,
      username,
    );
  } catch (error) {
    if (error instanceof DeliveryAuthorizationDeniedError)
      throw new UnrecoverableError(error.message);
    throw error;
  }

  if (!delivered) {
    // Soft failure (remote 4xx/5xx, timeout). Throw so BullMQ retries with the
    // tiered backoff until DELIVERY_JOB_ATTEMPTS is exhausted.
    throw new Error(`Delivery to ${targetInbox} failed (will retry)`);
  }
}

/** Run one queued Instagram Graph sync (lease, cooldown and budget apply inside). */
export async function processInstagramGraphSyncJob(
  job: Job<InstagramGraphSyncJobData>,
): Promise<void> {
  await instagramGraphConnector.runQueuedSync(job.data.actorId, job.data.trigger);
}

/**
 * Process one sharing-cleanup job. Delegates to `runSharingCleanup`, which is
 * already idempotent — a retry after a partial failure re-reads current state
 * and converges rather than double-sending.
 *
 * Exported for unit testing (see {@link processInboxJob}).
 */
export async function processSharingCleanupJob(job: Job<SharingCleanupJobData>): Promise<void> {
  const { oxyUserId, username } = job.data;
  await runSharingCleanup(oxyUserId, username);
}

/** Process one media-metadata enrich retry job. */
export async function processMediaMetadataEnrichWorkerJob(
  job: Job<MediaMetadataEnrichJobData>,
): Promise<void> {
  await processMediaMetadataEnrichJob(job.data.postId);
}

/** Process one post's subscriber notifications. */
export async function processSubscriberNotificationWorkerJob(
  job: Job<SubscriberNotificationJobData>,
): Promise<void> {
  await runSubscriberNotificationJob(job.data);
}

/**
 * Process one account-erasure job: one attempt, no queue retries (the ledger owns
 * them, `ACCOUNT_ERASURE_JOB_ATTEMPTS`). A job that could not claim the row
 * (`busy`: another task holds the account; `deferred`: a failed attempt's backoff
 * has not passed; `needs-operator`: the retry ceiling) completes quietly, because
 * the ledger row already says what happens next and the sweep schedules it. An
 * attempt that fails throws after recording itself, so the job shows as failed.
 * An event with no ledger row cannot be retried into existence and fails
 * permanently.
 */
export async function processAccountErasureJob(job: Job<AccountErasureJobData>): Promise<void> {
  const result = await processAccountErasure(job.data.eventId);
  if (result.outcome === 'unknown-event') {
    throw new UnrecoverableError('No account_erasures row for this event');
  }
}

/**
 * Converge one follow pair from the state Oxy answers now
 * (`services/federation/followSync/`). It throws unless the pair converged, so
 * the queue retries it. A pair that only has to wait (the sync's budget, a Follow
 * still being sent, Oxy's rate limit) goes back to the delayed jobs without
 * spending an attempt.
 */
export async function processFollowSyncJob(
  job: Job<FollowSyncJobData>,
  token?: string,
): Promise<void> {
  try {
    await convergeFollowPair(job.data);
  } catch (error) {
    let waitMs: number;
    if (error instanceof FollowSyncDeferredError) waitMs = error.retryInMs;
    else if (isOxyRateLimited(error)) {
      waitMs = Math.max(oxyRetryAfterMs(error) ?? 0, FOLLOW_SYNC_THROTTLED_WAIT_MS);
    } else throw error;
    await job.moveToDelayed(Date.now() + waitMs, token);
    throw new DelayedError();
  }
}

/** How long before a failed follow retry runs again: doubling from 30 s, capped. */
export function followSyncBackoff(attemptsMade: number): number {
  return Math.min(
    FOLLOW_SYNC_BACKOFF_BASE_MS * 2 ** Math.max(attemptsMade - 1, 0),
    FOLLOW_SYNC_BACKOFF_MAX_MS,
  );
}

/** Say so when a follow retry has used its last attempt: nothing else tries the pair again. */
export function reportExhaustedFollowSyncJob(
  job: Job<FollowSyncJobData> | undefined,
  error: Error,
): void {
  if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
  logger.error(
    '[FollowSync] a follow used its last retry and is left as it is until the pair changes again; the divergence report counts it',
    { attempts: job.attemptsMade, reason: followSyncErrorReason(error) },
  );
}

/**
 * The most times one drain job waits (for the repository's lock, its rate-limit
 * pause, or an account still being created) before it ends: about a day. Its
 * writes stay in the repository's list for the next drain.
 */
const ATPROTO_REPO_DRAIN_MAX_WAITS = 2_000;

/**
 * Apply one Bluesky repository's queued writes (`connectors/atproto/outbound/`).
 * A drain that has to wait goes back to the delayed jobs without spending an
 * attempt; one that fails on something that may pass throws, and BullMQ retries
 * it with its backoff.
 */
export async function processAtprotoRepoWriteJob(
  job: Job<AtprotoRepoWriteJobData>,
  token?: string,
): Promise<void> {
  const { did, oxyUserId } = job.data;
  const outcome = await atprotoConnector.drainRepository({ did, oxyUserId });
  if (outcome.kind === 'drained') return;
  const waits = (job.data.waits ?? 0) + 1;
  if (waits > ATPROTO_REPO_DRAIN_MAX_WAITS) {
    logger.warn('[BlueskyOutbound] a drain waited too long; its writes wait for the next one');
    return;
  }
  await job.updateData({ ...job.data, waits });
  await job.moveToDelayed(Date.now() + outcome.ms, token);
  throw new DelayedError();
}

/**
 * Dispatch a periodic job to the matching FederationJobScheduler task method.
 * The task implementations are unchanged — only the scheduling transport moved
 * to BullMQ.
 */
async function processPeriodicJob(job: Job<PeriodicJobData>): Promise<void> {
  const task: PeriodicTaskName = job.data.task;

  switch (task) {
    case 'refreshStaleActors':
      await federationJobScheduler.refreshStaleActors();
      break;
    case 'syncFollowedActorsPosts':
      await federationJobScheduler.syncFollowedActorsPosts();
      break;
    case 'syncRecentOutboxBackfills':
      await federationJobScheduler.syncRecentOutboxBackfills();
      break;
    case 'runMediaCacheWorker':
      await federationJobScheduler.runMediaCacheWorker();
      break;
    case 'runMediaCacheEviction':
      await federationJobScheduler.runMediaCacheEviction();
      break;
    case 'computeInterestScores':
      await federationJobScheduler.computeInterestScores();
      break;
    case 'flushEndorsementOutbox':
      await federationJobScheduler.flushEndorsementOutbox();
      break;
    case 'flushAffinityEvents':
      await federationJobScheduler.flushAffinityEvents();
      break;
    case 'syncInstagramFollowedAccounts':
      await federationJobScheduler.syncInstagramFollowedAccounts();
      break;
    case 'drainFederatedMediaDeletions':
      await federationJobScheduler.drainFederatedMediaDeletions();
      break;
    case 'runFederatedBannerMirrors':
      await federationJobScheduler.runFederatedBannerMirrors();
      break;
    case 'syncOxyMediaChanges':
      await federationJobScheduler.syncOxyMediaChanges();
      break;
    case 'syncOxyFileReferences':
      await federationJobScheduler.syncOxyFileReferences();
      break;
    case 'syncRemoteGraphMirror':
      await federationJobScheduler.syncRemoteGraphMirror();
      break;
    default: {
      // Exhaustiveness guard: an unknown task is a programming error, not a
      // transient failure — fail permanently rather than retry forever.
      const exhaustive: never = task;
      throw new UnrecoverableError(`Unknown periodic task: ${String(exhaustive)}`);
    }
  }
}

/**
 * Start the federation queue workers for this process. Idempotent — a second
 * call is a no-op. No-op when Redis is not configured.
 */
export function startWorkers(): void {
  if (workersStarted) return;
  if (!isQueueEnabled()) return;
  workersStarted = true;

  const connection = getQueueConnection();

  inboxWorker = new Worker<InboxJobData>(
    FEDERATION_INBOX_QUEUE,
    withShortFailures(processInboxJob),
    {
      connection,
      concurrency: INBOX_WORKER_CONCURRENCY,
    },
  );

  deliveryWorker = new Worker<DeliveryJobData>(
    FEDERATION_DELIVERY_QUEUE,
    withShortFailures(processDeliveryJob),
    {
      connection,
      concurrency: DELIVERY_WORKER_CONCURRENCY,
      settings: {
        backoffStrategy: (attemptsMade: number, type?: string): number => {
          if (type === DELIVERY_BACKOFF_STRATEGY) return deliveryBackoff(attemptsMade);
          // Unknown strategy name — fall back to the first tier rather than 0.
          return DELIVERY_BACKOFF_INTERVALS_MS[0];
        },
      },
    },
  );

  periodicWorker = new Worker<PeriodicJobData>(
    FEDERATION_PERIODIC_QUEUE,
    withShortFailures(processPeriodicJob),
    {
      connection,
      concurrency: PERIODIC_WORKER_CONCURRENCY,
    },
  );

  sharingCleanupWorker = new Worker<SharingCleanupJobData>(
    FEDERATION_SHARING_CLEANUP_QUEUE,
    withShortFailures(processSharingCleanupJob),
    {
      connection,
      concurrency: SHARING_CLEANUP_WORKER_CONCURRENCY,
    },
  );

  mediaMetadataEnrichWorker = new Worker<MediaMetadataEnrichJobData>(
    MEDIA_METADATA_ENRICH_QUEUE,
    withShortFailures(processMediaMetadataEnrichWorkerJob),
    {
      connection,
      concurrency: MEDIA_METADATA_ENRICH_WORKER_CONCURRENCY,
    },
  );

  subscriberNotificationWorker = new Worker<SubscriberNotificationJobData>(
    SUBSCRIBER_NOTIFICATION_QUEUE,
    withShortFailures(processSubscriberNotificationWorkerJob),
    {
      connection,
      concurrency: SUBSCRIBER_NOTIFICATION_WORKER_CONCURRENCY,
    },
  );

  accountErasureWorker = new Worker<AccountErasureJobData>(
    ACCOUNT_ERASURE_QUEUE,
    withShortFailures(processAccountErasureJob),
    {
      connection,
      concurrency: ACCOUNT_ERASURE_WORKER_CONCURRENCY,
      // An erasure can run for minutes; the job lock must outlive a batch.
      lockDuration: 5 * 60 * 1000,
    },
  );

  // Only when the connector is configured: an inert connector enqueues
  // nothing, and a worker would hold a Redis connection polling for nothing.
  instagramGraphSyncWorker = instagramGraphConnector.enabled
    ? new Worker<InstagramGraphSyncJobData>(
        INSTAGRAM_GRAPH_SYNC_QUEUE,
        withShortFailures(processInstagramGraphSyncJob),
        {
          connection,
          concurrency: INSTAGRAM_GRAPH_SYNC_WORKER_CONCURRENCY,
          lockDuration: INSTAGRAM_GRAPH_SYNC_LOCK_DURATION_MS,
        },
      )
    : null;

  // Only when purging is on (the flag and the token): otherwise nothing is
  // enqueued, and a worker would hold a Redis connection polling for nothing.
  // The limiter is per QUEUE, so it bounds the fleet's Cloudflare calls, not
  // each task's (`POST_PAGE_EDGE_PURGE_RATE_MAX`).
  postPageEdgePurgeWorker = isPostPageEdgePurgeEnabled()
    ? new Worker<PostPageEdgePurgeJobData>(
        POST_PAGE_EDGE_PURGE_QUEUE,
        withShortFailures(processPostPageEdgePurgeJob),
        {
          connection,
          concurrency: POST_PAGE_EDGE_PURGE_WORKER_CONCURRENCY,
          limiter: {
            max: POST_PAGE_EDGE_PURGE_RATE_MAX,
            duration: POST_PAGE_EDGE_PURGE_RATE_DURATION_MS,
          },
        },
      )
    : null;

  // Only while enforcing: the retries write follows. In any other mode they wait
  // in the queue, as the cursor waits, until enforce is back.
  followSyncWorker =
    config.federation.followSync === 'enforce'
      ? new Worker<FollowSyncJobData>(
          FEDERATION_FOLLOW_SYNC_QUEUE,
          withShortFailures(processFollowSyncJob),
          {
            connection,
            concurrency: FOLLOW_SYNC_WORKER_CONCURRENCY,
            limiter: { max: FOLLOW_SYNC_RATE_MAX, duration: FOLLOW_SYNC_RATE_DURATION_MS },
            settings: { backoffStrategy: followSyncBackoff },
          },
        )
      : null;
  followSyncWorker?.on('failed', reportExhaustedFollowSyncJob);

  // Only with the connector on: an inert connector queues nothing.
  atprotoRepoWritesWorker = atprotoConnector.enabled
    ? new Worker<AtprotoRepoWriteJobData>(
        ATPROTO_REPO_WRITES_QUEUE,
        withShortFailures(processAtprotoRepoWriteJob),
        {
          connection,
          concurrency: ATPROTO_REPO_WRITES_WORKER_CONCURRENCY,
          // A history drain applies up to fifty posts, each with its images.
          lockDuration: 2 * 60 * 1000,
        },
      )
    : null;

  releasePayloadWhenFinished(inboxWorker, getInboxQueue, ({ activity, verifiedActorUri }) => ({
    verifiedActorUri: short(verifiedActorUri),
    activity: { id: short(activity?.id), type: short(activity?.type) },
  }));
  releasePayloadWhenFinished(deliveryWorker, getDeliveryQueue, (data) => ({
    activityJson: { id: short(data.activityJson?.id), type: short(data.activityJson?.type) },
    targetInbox: short(data.targetInbox),
    senderOxyUserId: short(data.senderOxyUserId),
  }));

  for (const worker of [
    inboxWorker,
    deliveryWorker,
    periodicWorker,
    sharingCleanupWorker,
    mediaMetadataEnrichWorker,
    accountErasureWorker,
    subscriberNotificationWorker,
    ...(instagramGraphSyncWorker ? [instagramGraphSyncWorker] : []),
    ...(postPageEdgePurgeWorker ? [postPageEdgePurgeWorker] : []),
    ...(followSyncWorker ? [followSyncWorker] : []),
    ...(atprotoRepoWritesWorker ? [atprotoRepoWritesWorker] : []),
  ]) {
    worker.on('failed', (job, err) => {
      // "Oxy has not finished the metadata yet" is the enrich job's deliberate
      // retry signal, not a fault; only the attempt that gives up is worth a warn.
      if (
        err instanceof MediaMetadataPendingError &&
        job &&
        job.attemptsMade < (job.opts.attempts ?? 1)
      ) {
        logger.debug('[Queue] media metadata still pending; retry scheduled');
        return;
      }
      logger.warn('[Queue] job failed', {
        worker: worker.name,
        error: err,
        hasJob: Boolean(job),
      });
    });
    worker.on('error', (err) => {
      logger.error(`[Queue] worker ${worker.name} error`, err);
    });
  }

  startQueueMetrics();

  logger.info(
    'Queue workers started (inbox, delivery, periodic, sharing-cleanup, media-metadata-enrich, account-erasure, subscriber-notifications, instagram-graph-sync, post-page-edge-purge, federation-follow-sync, atproto-repo-writes)',
  );
}

/**
 * Close all workers, producer queues, and the shared ioredis connection. Wired
 * into the server's graceful shutdown.
 */
export async function shutdownQueues(): Promise<void> {
  if (!workersStarted && !isQueueEnabled()) {
    return;
  }

  stopQueueMetrics();

  const workers: Array<
    | Worker<InboxJobData>
    | Worker<DeliveryJobData>
    | Worker<PeriodicJobData>
    | Worker<SharingCleanupJobData>
    | Worker<MediaMetadataEnrichJobData>
    | Worker<AccountErasureJobData>
    | Worker<SubscriberNotificationJobData>
    | Worker<InstagramGraphSyncJobData>
    | Worker<PostPageEdgePurgeJobData>
    | Worker<FollowSyncJobData>
    | Worker<AtprotoRepoWriteJobData>
  > = [];
  if (inboxWorker) workers.push(inboxWorker);
  if (deliveryWorker) workers.push(deliveryWorker);
  if (periodicWorker) workers.push(periodicWorker);
  if (sharingCleanupWorker) workers.push(sharingCleanupWorker);
  if (mediaMetadataEnrichWorker) workers.push(mediaMetadataEnrichWorker);
  if (accountErasureWorker) workers.push(accountErasureWorker);
  if (subscriberNotificationWorker) workers.push(subscriberNotificationWorker);
  if (instagramGraphSyncWorker) workers.push(instagramGraphSyncWorker);
  if (postPageEdgePurgeWorker) workers.push(postPageEdgePurgeWorker);
  if (followSyncWorker) workers.push(followSyncWorker);
  if (atprotoRepoWritesWorker) workers.push(atprotoRepoWritesWorker);

  await Promise.allSettled(workers.map((w) => w.close()));

  inboxWorker = null;
  deliveryWorker = null;
  periodicWorker = null;
  sharingCleanupWorker = null;
  mediaMetadataEnrichWorker = null;
  accountErasureWorker = null;
  subscriberNotificationWorker = null;
  instagramGraphSyncWorker = null;
  postPageEdgePurgeWorker = null;
  followSyncWorker = null;
  atprotoRepoWritesWorker = null;
  workersStarted = false;

  await closeQueues();
  await closeQueueConnection();

  logger.info('Federation queue workers + connections closed');
}
