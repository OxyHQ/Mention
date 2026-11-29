import { createHash } from 'node:crypto';
import {
  getInboxQueue,
  getDeliveryQueue,
  getSharingCleanupQueue,
  getMediaMetadataEnrichQueue,
  getAccountErasureQueue,
  getInstagramGraphSyncQueue,
  getSubscriberNotificationQueue,
  getPostPageEdgePurgeQueue,
} from './queues';
import {
  DELIVERY_JOB_ATTEMPTS,
  DELIVERY_BACKOFF_STRATEGY,
  INBOX_JOB_ATTEMPTS,
  INBOX_BACKOFF_BASE_MS,
  INBOX_REMOVAL_BACKOFF_STRATEGY,
  INBOX_REMOVAL_JOB_ATTEMPTS,
  SHARING_CLEANUP_JOB_ATTEMPTS,
  SHARING_CLEANUP_BACKOFF_BASE_MS,
  MEDIA_METADATA_ENRICH_JOB_ATTEMPTS,
  MEDIA_METADATA_ENRICH_BACKOFF_BASE_MS,
  SUBSCRIBER_NOTIFICATION_JOB_ATTEMPTS,
  SUBSCRIBER_NOTIFICATION_BACKOFF_BASE_MS,
  ACCOUNT_ERASURE_JOB_ATTEMPTS,
  ACCOUNT_ERASURE_BACKOFF_BASE_MS,
  POST_PAGE_EDGE_PURGE_JOB_ATTEMPTS,
  POST_PAGE_EDGE_PURGE_BACKOFF_BASE_MS,
} from './constants';
import type {
  InboxJobData,
  DeliveryJobData,
  SharingCleanupJobData,
  MediaMetadataEnrichJobData,
  AccountErasureJobData,
  InstagramGraphSyncJobData,
  SubscriberNotificationJobData,
  PostPageEdgePurgeJobData,
} from './types';

/**
 * Producer helpers — the single place that enqueues federation jobs with the
 * correct dedupe `jobId`s. Callers must already hold a usable queue (these
 * return a boolean indicating whether the job was enqueued; `false` means the
 * queue is unavailable and the caller should use its inline/table-backed fallback).
 */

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

/** A `Delete`, delivered directly or relayed by a community (`Announce { Delete }`). */
export function isRemovalActivity(activity: Record<string, unknown>): boolean {
  const typeOf = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);
  const type = typeOf(activity.type);
  if (type === 'Delete') return true;
  const object = activity.object as { type?: unknown } | null | undefined;
  return type === 'Announce' && typeOf(object?.type) === 'Delete';
}

/**
 * Enqueue an inbound activity for asynchronous processing. Dedupes on the
 * verified actor URI and activity `id` so redelivery from the same actor is
 * idempotent without letting another actor suppress a reused activity id. Returns
 * false when no queue is available (caller should process inline) — that
 * includes the case where the activity has no stable `id` to dedupe on.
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
  // (BullMQ's default), so a transient defer would lose the activity. A
  // `Delete` gets a schedule of days (`INBOX_REMOVAL_BACKOFF_INTERVALS_MS`).
  const jobId = `inbox-${shortHash(`${data.verifiedActorUri}|${activityId}`)}`;
  // A job that exhausted its attempts is retained under the same id, and BullMQ
  // ignores an add for an id it holds: a redelivery replaces it.
  if ((await queue.getJobState(jobId)) === 'failed') await queue.remove(jobId);
  await queue.add(
    'inbox',
    data,
    isRemovalActivity(data.activity)
      ? {
          jobId,
          attempts: INBOX_REMOVAL_JOB_ATTEMPTS,
          backoff: { type: INBOX_REMOVAL_BACKOFF_STRATEGY },
        }
      : {
          jobId,
          attempts: INBOX_JOB_ATTEMPTS,
          backoff: { type: 'exponential', delay: INBOX_BACKOFF_BASE_MS },
        },
  );
  return true;
}

/**
 * Enqueue a single outbound delivery. Dedupes on (targetInbox + activity id) so
 * the same activity to the same inbox is not double-queued. Returns false when
 * no queue is available (caller should fall back to `federation_delivery_queue`).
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

  await queue.add('delivery', data, {
    ...(jobId ? { jobId } : {}),
    attempts: DELIVERY_JOB_ATTEMPTS,
    backoff: { type: DELIVERY_BACKOFF_STRATEGY },
  });
  return true;
}

/**
 * Enqueue a delivery with an explicit jobId. Used by the startup drain of the
 * `federation_delivery_queue` table so re-running the drain is idempotent (the
 * same row maps to the same BullMQ jobId and won't double-deliver).
 */
export async function enqueueDeliveryWithJobId(
  data: DeliveryJobData,
  jobId: string,
): Promise<boolean> {
  const queue = getDeliveryQueue();
  if (!queue) return false;

  await queue.add('delivery', data, {
    jobId,
    attempts: DELIVERY_JOB_ATTEMPTS,
    backoff: { type: DELIVERY_BACKOFF_STRATEGY },
  });
  return true;
}

/**
 * Enqueue a sharing-cleanup job. Dedupes on (oxyUserId + nonce) so the same
 * toggle-off event is never double-queued; a distinct nonce per toggle (the
 * route mints `String(Date.now())`) lets a user who flips sharing off, on,
 * then off again enqueue a fresh cleanup each time. Returns false when no
 * queue is available (caller should run `runSharingCleanup` inline).
 */
export async function enqueueSharingCleanup(data: SharingCleanupJobData): Promise<boolean> {
  const queue = getSharingCleanupQueue();
  if (!queue) return false;

  await queue.add('sharing-cleanup', data, {
    jobId: `sharingcleanup-${shortHash(`${data.oxyUserId}|${data.nonce}`)}`,
    attempts: SHARING_CLEANUP_JOB_ATTEMPTS,
    backoff: { type: 'exponential', delay: SHARING_CLEANUP_BACKOFF_BASE_MS },
  });
  return true;
}

/** Enqueue a post media-metadata enrich retry. Dedupes on postId. */
export async function enqueueMediaMetadataEnrich(
  data: MediaMetadataEnrichJobData,
): Promise<boolean> {
  const queue = getMediaMetadataEnrichQueue();
  if (!queue) return false;

  await queue.add('media-metadata-enrich', data, {
    jobId: `mediameta-${shortHash(data.postId)}`,
    attempts: MEDIA_METADATA_ENRICH_JOB_ATTEMPTS,
    backoff: { type: 'exponential', delay: MEDIA_METADATA_ENRICH_BACKOFF_BASE_MS },
  });
  return true;
}

/**
 * Enqueue an account erasure. `generation` is the ledger row's attempt count at
 * enqueue time: a redelivered webhook for a pending event maps to the SAME job id
 * (deduped), while the sweep re-enqueueing a failed row gets a new one, because
 * BullMQ keeps a failed job's id and would otherwise refuse the re-add.
 * Returns false when no queue is available.
 */
export async function enqueueAccountErasure(
  data: AccountErasureJobData,
  generation: number,
): Promise<boolean> {
  const queue = getAccountErasureQueue();
  if (!queue) return false;

  await queue.add('account-erasure', data, {
    jobId: `accounterasure-${shortHash(`${data.eventId}|${generation}`)}`,
    attempts: ACCOUNT_ERASURE_JOB_ATTEMPTS,
    backoff: { type: 'exponential', delay: ACCOUNT_ERASURE_BACKOFF_BASE_MS },
  });
  return true;
}

/**
 * Enqueue one Instagram Graph sync. The job id dedupes a burst of views or
 * follows of one actor into ONE queued run; the job is removed as soon as it
 * settles, so the id stops deduping once the run is over and the per-actor
 * lease and cooldown decide the next one. No retries: a withheld or failed run
 * is picked up by the next trigger or the periodic job.
 */
export async function enqueueInstagramGraphSync(data: InstagramGraphSyncJobData): Promise<boolean> {
  const queue = getInstagramGraphSyncQueue();
  if (!queue) return false;

  await queue.add('instagram-graph-sync', data, {
    jobId: `igsync-${shortHash(`${data.actorId}|${data.trigger}`)}`,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
  return true;
}

/** Enqueue a post's subscriber notifications. Dedupes on postId. */
export async function enqueueSubscriberNotifications(
  data: SubscriberNotificationJobData,
): Promise<boolean> {
  const queue = getSubscriberNotificationQueue();
  if (!queue) return false;

  await queue.add('subscriber-notifications', data, {
    jobId: `subnotify-${shortHash(data.postId)}`,
    attempts: SUBSCRIBER_NOTIFICATION_JOB_ATTEMPTS,
    backoff: { type: 'exponential', delay: SUBSCRIBER_NOTIFICATION_BACKOFF_BASE_MS },
  });
  return true;
}

/**
 * Enqueue one edge-purge job. `dedupeKey` collapses copies of one trigger into
 * one job: an Oxy account change reaches EVERY task, and each would otherwise
 * enqueue its own sweep of the same author. Returns false when no queue is
 * available.
 */
export async function enqueuePostPageEdgePurge(
  data: PostPageEdgePurgeJobData,
  options: { priority: number; delayMs: number; dedupeKey?: string },
): Promise<boolean> {
  const queue = getPostPageEdgePurgeQueue();
  if (!queue) return false;

  await queue.add(data.kind === 'posts' ? 'post-pages' : 'author-pages', data, {
    ...(options.dedupeKey ? { jobId: `edgepurge-${shortHash(options.dedupeKey)}` } : {}),
    priority: options.priority,
    delay: options.delayMs,
    attempts: POST_PAGE_EDGE_PURGE_JOB_ATTEMPTS,
    backoff: { type: 'exponential', delay: POST_PAGE_EDGE_PURGE_BACKOFF_BASE_MS },
  });
  return true;
}
