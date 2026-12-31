import { createHash, randomUUID } from 'node:crypto';
import {
  getInboxQueue,
  getDeliveryQueue,
  getSharingCleanupQueue,
  getMediaMetadataEnrichQueue,
  getAccountErasureQueue,
  getInstagramGraphSyncQueue,
  getSubscriberNotificationQueue,
  getPostPageEdgePurgeQueue,
  getFollowSyncQueue,
  getAtprotoRepoWritesQueue,
} from './queues';
import { queueAdmissionMode } from './admissionMode';
import { addWithinCapacity, countPending } from './capacity';
import { beginDeliveryOverflow, isDeliveryOverflowing } from './deliveryOverflow';
import { QueueFullError, type RefusalReason } from './queueFullError';
import {
  DELIVERY_JOB_ATTEMPTS,
  DELIVERY_BACKOFF_STRATEGY,
  INBOX_JOB_ATTEMPTS,
  INBOX_BACKOFF_BASE_MS,
  SHARING_CLEANUP_JOB_ATTEMPTS,
  SHARING_CLEANUP_BACKOFF_BASE_MS,
  MEDIA_METADATA_ENRICH_JOB_ATTEMPTS,
  MEDIA_METADATA_ENRICH_BACKOFF_BASE_MS,
  SUBSCRIBER_NOTIFICATION_JOB_ATTEMPTS,
  SUBSCRIBER_NOTIFICATION_BACKOFF_BASE_MS,
  ACCOUNT_ERASURE_JOB_ATTEMPTS,
  POST_PAGE_EDGE_PURGE_JOB_ATTEMPTS,
  MEDIA_EDGE_PURGE_JOB_ATTEMPTS,
  POST_PAGE_EDGE_PURGE_BACKOFF_BASE_MS,
  POST_PAGE_EDGE_PURGE_PRIORITY_SWEEP,
  INBOX_REMOVAL_MAX_DELAYED,
  FEDERATION_DELIVERY_QUEUE,
  FEDERATION_INBOX_QUEUE,
  DELIVERY_DRAIN_RESERVE_BUDGET_FACTOR,
  DELIVERY_DRAIN_RESERVE_JOBS,
  POST_PAGE_EDGE_PURGE_QUEUE,
  QUEUE_CAPACITY,
  FEDERATION_FOLLOW_SYNC_QUEUE,
  FOLLOW_SYNC_JOB_ATTEMPTS,
  FOLLOW_SYNC_BACKOFF_STRATEGY,
  FOLLOW_SYNC_FIRST_DELAY_MS,
  ATPROTO_REPO_WRITES_JOB_ATTEMPTS,
  ATPROTO_REPO_WRITES_BACKOFF_BASE_MS,
} from './constants';
import { compactRemovalJob, isRemovalActivity } from './inboxRemoval';
import type {
  InboxJobData,
  DeliveryJobData,
  SharingCleanupJobData,
  MediaMetadataEnrichJobData,
  AccountErasureJobData,
  InstagramGraphSyncJobData,
  SubscriberNotificationJobData,
  PostPageEdgePurgeJobData,
  FollowSyncJobData,
  AtprotoRepoWriteJobData,
} from './types';

/**
 * Producer helpers — the single place that enqueues federation jobs with the
 * correct dedupe `jobId`s. Callers must already hold a usable queue (these
 * return a boolean indicating whether the job was enqueued; `false` means the
 * queue is unavailable and the caller should use its inline/table-backed fallback).
 *
 * Every add is measured against the queue's capacity (`queue/capacity`), which
 * refuses only under `QUEUE_ADMISSION_MODE=enforce`. What a full queue then means
 * is each producer's to say: `false` where the caller's fallback keeps the work, a
 * `QueueFullError` where that fallback would be wrong.
 */

/** What the table drain may fill: the delivery queue's bounds and its reserve. */
const DELIVERY_DRAIN_MAX_PENDING =
  QUEUE_CAPACITY[FEDERATION_DELIVERY_QUEUE].maxPending + DELIVERY_DRAIN_RESERVE_JOBS;
const DELIVERY_DRAIN_BUDGET_BYTES = Math.floor(
  (QUEUE_CAPACITY[FEDERATION_DELIVERY_QUEUE].payload?.budgetBytes ?? 0) *
    DELIVERY_DRAIN_RESERVE_BUDGET_FACTOR,
);
/** The BullMQ job name of each kind of edge purge (a label in the queue's UI). */
const EDGE_PURGE_JOB_NAMES: Record<PostPageEdgePurgeJobData['kind'], string> = {
  posts: 'post-pages',
  author: 'author-pages',
  profiles: 'profile-pages',
  media: 'media-tags',
};

/** Room left to a person's own action while sweeps queue page purges. */
const EDGE_PURGE_SWEEP_MAX_PENDING = QUEUE_CAPACITY[POST_PAGE_EDGE_PURGE_QUEUE].maxPending / 2;

/**
 * Hex characters of the SHA-256 digest kept for a jobId. 40 hex chars = 160
 * bits, collision-safe while keeping Redis keys short.
 */
const JOB_ID_HASH_LENGTH = 40;

/**
 * Stable short hash used to build collision-safe, length-bounded jobIds. Output
 * is lowercase hex, so a `<prefix>-<hash>` jobId never contains a `:` — BullMQ
 * rejects any custom jobId containing a colon (unless it splits into exactly 3
 * parts, a deprecated repeatable-job compat path we must not rely on), which
 * would make every enqueue throw and silently fall back to the table-backed queue.
 */
function shortHash(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, JOB_ID_HASH_LENGTH);
}

/**
 * Enqueue an inbound activity for asynchronous processing. Dedupes on the
 * verified actor URI and activity `id` so redelivery from the same actor is
 * idempotent without letting another actor suppress a reused activity id. Returns
 * false when no queue is available (caller should process inline) — that
 * includes the case where the activity has no stable `id` to dedupe on. Throws
 * `QueueFullError` when the queue has no room: processing inline would only move
 * the load, so the origin is asked to deliver again (`queue/inboxBackpressure`).
 */
export async function enqueueInboxActivity(data: InboxJobData): Promise<boolean> {
  const queue = getInboxQueue();
  if (!queue) return false;

  const activityId = typeof data.activity.id === 'string' ? data.activity.id : undefined;
  if (!activityId) return false;

  // Bounded retry: inbound processing is mostly local DB work, but it can DEFER
  // when a federated post's actor is not yet resolved to an Oxy user
  // (`ActorResolutionPendingError`) — e.g. Oxy was unreachable. Retrying with
  // exponential backoff lets a later attempt insert the post with a real author
  // instead of an orphan. A permanently-unresolvable actor (dead remote
  // instance) exhausts the attempts and the activity is dropped — never stored
  // as an orphan. Without these options the inbox job would run only ONCE
  // (BullMQ's default), so a transient defer would lose the activity.
  const jobId = `inbox-${shortHash(`${data.verifiedActorUri}|${activityId}`)}`;
  const removal = isRemovalActivity(data.activity);
  // A removal is stored reduced to what it needs, and may wait longer than this
  // budget (`queue/inboxRemoval`). One that names nothing storable is done.
  const stored = removal ? compactRemovalJob(data) : data;
  if (!stored) return true;
  // A job that exhausted its attempts is retained under the same id, and BullMQ
  // ignores an add for an id it holds: a redelivery replaces it.
  const held = await queue.getJob(jobId);
  if (held) {
    if (!(await held.isFailed())) return true;
    await held.remove();
  }
  const refused = await addWithinCapacity(
    queue,
    {
      jobId,
      data: stored,
      // A removal keeps room of its own, as much as may be waiting at once.
      ...(removal
        ? {
            maxPending:
              QUEUE_CAPACITY[FEDERATION_INBOX_QUEUE].maxPending + INBOX_REMOVAL_MAX_DELAYED,
          }
        : {}),
    },
    () =>
      queue.add('inbox', stored, {
        jobId,
        attempts: INBOX_JOB_ATTEMPTS,
        backoff: { type: 'exponential', delay: INBOX_BACKOFF_BASE_MS },
        ...(removal ? { stackTraceLimit: 1 } : {}),
      }),
  );
  if (refused) throw new QueueFullError(queue.name, refused);
  return true;
}

/**
 * Enqueue a single outbound delivery. Dedupes on (targetInbox + activity id) so
 * the same activity to the same inbox is not double-queued. Returns false when
 * no queue is available (caller should fall back to `federation_delivery_queue`).
 * Under `enforce` also when it is full, and while earlier deliveries still wait in
 * that table, which the leader drains (`queue/deliveryOverflow`).
 */
export async function enqueueDelivery(data: DeliveryJobData): Promise<boolean> {
  const queue = getDeliveryQueue();
  if (!queue) return false;

  const activityId = typeof data.activityJson.id === 'string' ? data.activityJson.id : undefined;
  // Without a stable activity id we cannot safely dedupe; fall back to letting
  // BullMQ assign a fresh id (every enqueue is a distinct delivery attempt).
  const jobId = activityId
    ? `delivery-${shortHash(`${data.targetInbox}|${activityId}`)}`
    : undefined;

  // A Follow keeps one activity id for its pair of accounts, and BullMQ ignores
  // an add for an id it holds: a retained finished job would swallow the Follow
  // sent again (after a failure, a rejection or an unfollow).
  if (jobId && data.activityJson.type === 'Follow') {
    const held = await queue.getJob(jobId);
    if (held && ((await held.isCompleted()) || (await held.isFailed()))) await held.remove();
  }

  const enforced = queueAdmissionMode() === 'enforce';
  if (enforced && (await isDeliveryOverflowing(queue))) {
    return Boolean(jobId && (await queue.getJob(jobId)));
  }
  const refused = await addWithinCapacity(queue, { jobId, data }, () =>
    queue.add('delivery', data, {
      ...(jobId ? { jobId } : {}),
      attempts: DELIVERY_JOB_ATTEMPTS,
      backoff: { type: DELIVERY_BACKOFF_STRATEGY },
    }),
  );
  // Data the queue never takes would hold the overflow open for good.
  if (refused && refused !== 'payload-size') await beginDeliveryOverflow(queue);
  return !refused;
}

/** How the drain's offer of one table row went. */
export type DrainOutcome = 'queued' | 'unavailable' | RefusalReason;

/**
 * Enqueue a delivery with an explicit jobId. Used by the drain of the
 * `federation_delivery_queue` table so re-running it is idempotent (the same row
 * maps to the same BullMQ jobId and won't double-deliver). A refusal is not
 * counted: the row stays and is offered again.
 */
export async function enqueueDeliveryWithJobId(
  data: DeliveryJobData,
  jobId: string,
): Promise<DrainOutcome> {
  const queue = getDeliveryQueue();
  if (!queue) return 'unavailable';

  const refused = await addWithinCapacity(
    queue,
    {
      jobId,
      data,
      maxPending: DELIVERY_DRAIN_MAX_PENDING,
      budgetBytes: DELIVERY_DRAIN_BUDGET_BYTES,
      quiet: true,
    },
    () =>
      queue.add('delivery', data, {
        jobId,
        attempts: DELIVERY_JOB_ATTEMPTS,
        backoff: { type: DELIVERY_BACKOFF_STRATEGY },
      }),
  );
  return refused ?? 'queued';
}

/**
 * Enqueue a sharing-cleanup job. Dedupes on (oxyUserId + nonce) so the same
 * toggle-off event is never double-queued; a distinct nonce per toggle (the
 * route mints `String(Date.now())`) lets a user who flips sharing off, on,
 * then off again enqueue a fresh cleanup each time. Returns false when no
 * queue is available or it is full (caller should run `runSharingCleanup` inline).
 */
export async function enqueueSharingCleanup(data: SharingCleanupJobData): Promise<boolean> {
  const queue = getSharingCleanupQueue();
  if (!queue) return false;

  const jobId = `sharingcleanup-${shortHash(`${data.oxyUserId}|${data.nonce}`)}`;
  const refused = await addWithinCapacity(queue, { jobId, data }, () =>
    queue.add('sharing-cleanup', data, {
      jobId,
      attempts: SHARING_CLEANUP_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: SHARING_CLEANUP_BACKOFF_BASE_MS },
    }),
  );
  return !refused;
}

/**
 * Enqueue a post media-metadata enrich retry. Dedupes on postId. A full queue
 * returns false and the retry is not made.
 */
export async function enqueueMediaMetadataEnrich(
  data: MediaMetadataEnrichJobData,
): Promise<boolean> {
  const queue = getMediaMetadataEnrichQueue();
  if (!queue) return false;

  const jobId = `mediameta-${shortHash(data.postId)}`;
  const refused = await addWithinCapacity(queue, { jobId, data }, () =>
    queue.add('media-metadata-enrich', data, {
      jobId,
      attempts: MEDIA_METADATA_ENRICH_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: MEDIA_METADATA_ENRICH_BACKOFF_BASE_MS },
    }),
  );
  return !refused;
}

/**
 * Enqueue an account erasure. `generation` is the ledger row's attempt count at
 * enqueue time: a redelivered webhook for a pending event maps to the SAME job id
 * (deduped), while the sweep re-enqueueing a failed row gets a new one, because
 * BullMQ keeps a failed job's id and would otherwise refuse the re-add.
 * Returns false when no queue is available. Throws `QueueFullError` when it is
 * full: the ledger row stays pending for the reconciliation sweep.
 */
export async function enqueueAccountErasure(
  data: AccountErasureJobData,
  generation: number,
): Promise<boolean> {
  const queue = getAccountErasureQueue();
  if (!queue) return false;

  const jobId = `accounterasure-${shortHash(`${data.eventId}|${generation}`)}`;
  const refused = await addWithinCapacity(queue, { jobId, data }, () =>
    queue.add('account-erasure', data, {
      jobId,
      attempts: ACCOUNT_ERASURE_JOB_ATTEMPTS,
      // A job that ends without running (`busy`, `deferred`) must not keep its id:
      // a kept id would swallow the sweep's enqueue of the same generation. The
      // ledger row records every completion.
      removeOnComplete: true,
    }),
  );
  if (refused) throw new QueueFullError(queue.name, refused);
  return true;
}

/**
 * Enqueue one Instagram Graph sync. The job id dedupes a burst of views or
 * follows of one actor into ONE queued run; the job is removed as soon as it
 * settles, so the id stops deduping once the run is over and the per-actor
 * lease and cooldown decide the next one. No retries: a withheld or failed run
 * is picked up by the next trigger or the periodic job. So is one a full queue
 * refuses, which still returns true: running it here would not bound anything.
 */
export async function enqueueInstagramGraphSync(data: InstagramGraphSyncJobData): Promise<boolean> {
  const queue = getInstagramGraphSyncQueue();
  if (!queue) return false;

  const jobId = `igsync-${shortHash(`${data.actorId}|${data.trigger}`)}`;
  await addWithinCapacity(queue, { jobId, data }, () =>
    queue.add('instagram-graph-sync', data, {
      jobId,
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: true,
    }),
  );
  return true;
}

/**
 * Enqueue a post's subscriber notifications. Dedupes on postId. Returns false
 * when no queue is available or it is full (caller notifies here).
 */
export async function enqueueSubscriberNotifications(
  data: SubscriberNotificationJobData,
): Promise<boolean> {
  const queue = getSubscriberNotificationQueue();
  if (!queue) return false;

  const jobId = `subnotify-${shortHash(data.postId)}`;
  const refused = await addWithinCapacity(queue, { jobId, data }, () =>
    queue.add('subscriber-notifications', data, {
      jobId,
      attempts: SUBSCRIBER_NOTIFICATION_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: SUBSCRIBER_NOTIFICATION_BACKOFF_BASE_MS },
    }),
  );
  return !refused;
}

/**
 * Enqueue one edge-purge job. `dedupeKey` collapses copies of one trigger into
 * one job: an Oxy account change reaches EVERY task, and each would otherwise
 * enqueue its own sweep of the same author. Returns false when no queue is
 * available. Throws `QueueFullError` when it is full, so the caller records the
 * purge as failed instead of making it outside the queue's rate limit.
 */
export async function enqueuePostPageEdgePurge(
  data: PostPageEdgePurgeJobData,
  options: { priority: number; delayMs: number; dedupeKey?: string },
): Promise<boolean> {
  const queue = getPostPageEdgePurgeQueue();
  if (!queue) return false;

  const jobId = options.dedupeKey ? `edgepurge-${shortHash(options.dedupeKey)}` : undefined;
  const refused = await addWithinCapacity(
    queue,
    {
      jobId,
      data,
      ...(options.priority === POST_PAGE_EDGE_PURGE_PRIORITY_SWEEP
        ? { maxPending: EDGE_PURGE_SWEEP_MAX_PENDING }
        : {}),
    },
    () =>
      queue.add(EDGE_PURGE_JOB_NAMES[data.kind], data, {
        ...(jobId ? { jobId } : {}),
        priority: options.priority,
        delay: options.delayMs,
        attempts:
          data.kind === 'media' ? MEDIA_EDGE_PURGE_JOB_ATTEMPTS : POST_PAGE_EDGE_PURGE_JOB_ATTEMPTS,
        backoff: { type: 'exponential', delay: POST_PAGE_EDGE_PURGE_BACKOFF_BASE_MS },
      }),
  );
  if (refused) throw new QueueFullError(queue.name, refused);
  return true;
}

/**
 * Enqueue the retry of one follow pair, one job per pair. A job still waiting is
 * replaced, so that a new failure gets the whole schedule of attempts and not
 * what an older one has left of it; one a worker is running may have read the
 * state before this failure, so a second job is added beside it.
 *
 * Returns false when no queue is available or it is full (the caller keeps its
 * cursor). The bound holds in every admission mode: a refused retry is not lost,
 * and an unbounded queue of them would be.
 */
export async function enqueueFollowSyncRetry(data: FollowSyncJobData): Promise<boolean> {
  const queue = getFollowSyncQueue();
  if (!queue) return false;

  const own = `followsync-${shortHash(`${data.followerId}|${data.targetId}`)}`;
  let jobId = own;
  let held = await queue.getJob(jobId);
  if (held && (await held.isActive())) {
    jobId = `${own}-next`;
    held = await queue.getJob(jobId);
    if (held && (await held.isActive())) {
      jobId = `${own}-${Date.now()}`;
      held = undefined;
    }
  }
  const waiting = held && !(await held.isCompleted()) && !(await held.isFailed());
  if (
    !waiting &&
    (await countPending(queue)) >= QUEUE_CAPACITY[FEDERATION_FOLLOW_SYNC_QUEUE].maxPending
  ) {
    return false;
  }
  try {
    await held?.remove();
  } catch (error) {
    // A worker took it meanwhile, and reads the state from now on. Any other
    // failure leaves this one held by nothing.
    if (await held?.isActive()) return true;
    throw error;
  }
  const refused = await addWithinCapacity(queue, { jobId, data }, () =>
    queue.add('follow-sync', data, {
      jobId,
      delay: FOLLOW_SYNC_FIRST_DELAY_MS,
      attempts: FOLLOW_SYNC_JOB_ATTEMPTS,
      backoff: { type: FOLLOW_SYNC_BACKOFF_STRATEGY },
      removeOnComplete: true,
    }),
  );
  return !refused;
}

/**
 * Enqueue a drain of one Bluesky repository, after its writes were pushed onto
 * its list. Every push adds its own job (the id carries the DID): a drain that
 * finds the repository taken waits for it, and one that finds the list empty
 * ends, so no write is left without a job after it. Returns false when no queue
 * is available or it is full; the writes then wait in the list for the next one.
 */
export async function enqueueAtprotoRepoDrain(data: AtprotoRepoWriteJobData): Promise<boolean> {
  const queue = getAtprotoRepoWritesQueue();
  if (!queue) return false;
  const did = data.did.replace(/[^A-Za-z0-9._-]/g, '_');
  const jobId = `atproto-repo-${did}-${randomUUID()}`;
  const refused = await addWithinCapacity(queue, { jobId, data }, () =>
    queue.add('drain', data, {
      jobId,
      attempts: ATPROTO_REPO_WRITES_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: ATPROTO_REPO_WRITES_BACKOFF_BASE_MS },
      removeOnComplete: true,
    }),
  );
  return !refused;
}
