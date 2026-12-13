import { Queue, type QueueOptions } from 'bullmq';
import { getQueueConnection, isQueueEnabled } from './connection';
import {
  FEDERATION_INBOX_QUEUE,
  FEDERATION_DELIVERY_QUEUE,
  FEDERATION_PERIODIC_QUEUE,
  FEDERATION_SHARING_CLEANUP_QUEUE,
  INSTAGRAM_GRAPH_SYNC_QUEUE,
  MEDIA_METADATA_ENRICH_QUEUE,
  SUBSCRIBER_NOTIFICATION_QUEUE,
  ACCOUNT_ERASURE_QUEUE,
  POST_PAGE_EDGE_PURGE_QUEUE,
  FEDERATION_FOLLOW_SYNC_QUEUE,
  ATPROTO_REPO_WRITES_QUEUE,
  JOB_STACK_TRACE_LIMIT,
  QUEUE_EVENTS_MAX_LENGTH,
  QUEUE_RETENTION,
} from './constants';
import type {
  InboxJobData,
  DeliveryJobData,
  PeriodicJobData,
  SharingCleanupJobData,
  InstagramGraphSyncJobData,
  MediaMetadataEnrichJobData,
  AccountErasureJobData,
  SubscriberNotificationJobData,
  PostPageEdgePurgeJobData,
  FollowSyncJobData,
  AtprotoRepoWriteJobData,
} from './types';

/**
 * Lazily-constructed BullMQ producer queues.
 *
 * Queues are created on first access (never at import time) and reuse the
 * single shared ioredis connection. What a queue keeps of a finished job is set
 * here so producers don't have to repeat it at every `add()` call; how much may
 * wait is `queue/capacity`'s.
 */

function baseQueueOptions(name: string): QueueOptions {
  const { completed, failed } = QUEUE_RETENTION[name];
  return {
    connection: getQueueConnection(),
    defaultJobOptions: {
      removeOnComplete: { ...completed },
      removeOnFail: { ...failed },
      stackTraceLimit: JOB_STACK_TRACE_LIMIT,
    },
    streams: { events: { maxLen: QUEUE_EVENTS_MAX_LENGTH } },
  };
}

let inboxQueue: Queue<InboxJobData> | null = null;
let deliveryQueue: Queue<DeliveryJobData> | null = null;
let periodicQueue: Queue<PeriodicJobData> | null = null;
let sharingCleanupQueue: Queue<SharingCleanupJobData> | null = null;
let mediaMetadataEnrichQueue: Queue<MediaMetadataEnrichJobData> | null = null;
let accountErasureQueue: Queue<AccountErasureJobData> | null = null;
let subscriberNotificationQueue: Queue<SubscriberNotificationJobData> | null = null;
let instagramGraphSyncQueue: Queue<InstagramGraphSyncJobData> | null = null;
let postPageEdgePurgeQueue: Queue<PostPageEdgePurgeJobData> | null = null;
let followSyncQueue: Queue<FollowSyncJobData> | null = null;
let atprotoRepoWritesQueue: Queue<AtprotoRepoWriteJobData> | null = null;

/**
 * Get the inbound-activity queue, or null when Redis is not configured (callers
 * fall back to inline processing).
 */
export function getInboxQueue(): Queue<InboxJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!inboxQueue) {
    inboxQueue = new Queue<InboxJobData>(
      FEDERATION_INBOX_QUEUE,
      baseQueueOptions(FEDERATION_INBOX_QUEUE),
    );
  }
  return inboxQueue;
}

/**
 * Get the outbound-delivery queue, or null when Redis is not configured
 * (callers fall back to the `federation_delivery_queue` table).
 */
export function getDeliveryQueue(): Queue<DeliveryJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!deliveryQueue) {
    deliveryQueue = new Queue<DeliveryJobData>(
      FEDERATION_DELIVERY_QUEUE,
      baseQueueOptions(FEDERATION_DELIVERY_QUEUE),
    );
  }
  return deliveryQueue;
}

/**
 * Get the periodic (repeatable-job) queue, or null when Redis is not
 * configured. Periodic schedules are registered onto this queue ONLY by the
 * elected scheduler leader.
 */
export function getPeriodicQueue(): Queue<PeriodicJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!periodicQueue) {
    periodicQueue = new Queue<PeriodicJobData>(
      FEDERATION_PERIODIC_QUEUE,
      baseQueueOptions(FEDERATION_PERIODIC_QUEUE),
    );
  }
  return periodicQueue;
}

/**
 * Get the sharing-cleanup queue, or null when Redis is not configured (callers
 * fall back to inline fire-and-forget processing of `runSharingCleanup`).
 */
export function getSharingCleanupQueue(): Queue<SharingCleanupJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!sharingCleanupQueue) {
    sharingCleanupQueue = new Queue<SharingCleanupJobData>(
      FEDERATION_SHARING_CLEANUP_QUEUE,
      baseQueueOptions(FEDERATION_SHARING_CLEANUP_QUEUE),
    );
  }
  return sharingCleanupQueue;
}

/** Get the subscriber-notification queue, or null when Redis is not configured. */
export function getSubscriberNotificationQueue(): Queue<SubscriberNotificationJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!subscriberNotificationQueue) {
    subscriberNotificationQueue = new Queue<SubscriberNotificationJobData>(
      SUBSCRIBER_NOTIFICATION_QUEUE,
      baseQueueOptions(SUBSCRIBER_NOTIFICATION_QUEUE),
    );
  }
  return subscriberNotificationQueue;
}

/** Get the media-metadata enrich queue, or null when Redis is not configured. */
export function getMediaMetadataEnrichQueue(): Queue<MediaMetadataEnrichJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!mediaMetadataEnrichQueue) {
    mediaMetadataEnrichQueue = new Queue<MediaMetadataEnrichJobData>(
      MEDIA_METADATA_ENRICH_QUEUE,
      baseQueueOptions(MEDIA_METADATA_ENRICH_QUEUE),
    );
  }
  return mediaMetadataEnrichQueue;
}

/** Get the account-erasure queue, or null when Redis is not configured. */
export function getAccountErasureQueue(): Queue<AccountErasureJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!accountErasureQueue) {
    accountErasureQueue = new Queue<AccountErasureJobData>(
      ACCOUNT_ERASURE_QUEUE,
      baseQueueOptions(ACCOUNT_ERASURE_QUEUE),
    );
  }
  return accountErasureQueue;
}

/** Get the Instagram Graph sync queue, or null when Redis is not configured. */
export function getInstagramGraphSyncQueue(): Queue<InstagramGraphSyncJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!instagramGraphSyncQueue) {
    instagramGraphSyncQueue = new Queue<InstagramGraphSyncJobData>(
      INSTAGRAM_GRAPH_SYNC_QUEUE,
      baseQueueOptions(INSTAGRAM_GRAPH_SYNC_QUEUE),
    );
  }
  return instagramGraphSyncQueue;
}

/** Get the follow-sync retry queue, or null when Redis is not configured. */
export function getFollowSyncQueue(): Queue<FollowSyncJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!followSyncQueue) {
    followSyncQueue = new Queue<FollowSyncJobData>(
      FEDERATION_FOLLOW_SYNC_QUEUE,
      baseQueueOptions(FEDERATION_FOLLOW_SYNC_QUEUE),
    );
  }
  return followSyncQueue;
}

/** The Bluesky repository-writes queue, or null when Redis is not configured. */
export function getAtprotoRepoWritesQueue(): Queue<AtprotoRepoWriteJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!atprotoRepoWritesQueue) {
    atprotoRepoWritesQueue = new Queue<AtprotoRepoWriteJobData>(
      ATPROTO_REPO_WRITES_QUEUE,
      baseQueueOptions(ATPROTO_REPO_WRITES_QUEUE),
    );
  }
  return atprotoRepoWritesQueue;
}

export function getPostPageEdgePurgeQueue(): Queue<PostPageEdgePurgeJobData> | null {
  if (!isQueueEnabled()) return null;
  if (!postPageEdgePurgeQueue) {
    postPageEdgePurgeQueue = new Queue<PostPageEdgePurgeJobData>(
      POST_PAGE_EDGE_PURGE_QUEUE,
      baseQueueOptions(POST_PAGE_EDGE_PURGE_QUEUE),
    );
  }
  return postPageEdgePurgeQueue;
}

/** Close all open producer queues. Internal — used by {@link shutdownQueues}. */
export async function closeQueues(): Promise<void> {
  const open: Array<
    | Queue<InboxJobData>
    | Queue<DeliveryJobData>
    | Queue<PeriodicJobData>
    | Queue<SharingCleanupJobData>
    | Queue<MediaMetadataEnrichJobData>
    | Queue<AccountErasureJobData>
    | Queue<InstagramGraphSyncJobData>
    | Queue<PostPageEdgePurgeJobData>
    | Queue<FollowSyncJobData>
    | Queue<AtprotoRepoWriteJobData>
  > = [];
  if (inboxQueue) open.push(inboxQueue);
  if (deliveryQueue) open.push(deliveryQueue);
  if (periodicQueue) open.push(periodicQueue);
  if (sharingCleanupQueue) open.push(sharingCleanupQueue);
  if (mediaMetadataEnrichQueue) open.push(mediaMetadataEnrichQueue);
  if (subscriberNotificationQueue) open.push(subscriberNotificationQueue);
  if (accountErasureQueue) open.push(accountErasureQueue);
  if (instagramGraphSyncQueue) open.push(instagramGraphSyncQueue);
  if (postPageEdgePurgeQueue) open.push(postPageEdgePurgeQueue);
  if (followSyncQueue) open.push(followSyncQueue);
  if (atprotoRepoWritesQueue) open.push(atprotoRepoWritesQueue);

  await Promise.allSettled(open.map((q) => q.close()));

  inboxQueue = null;
  deliveryQueue = null;
  periodicQueue = null;
  sharingCleanupQueue = null;
  mediaMetadataEnrichQueue = null;
  subscriberNotificationQueue = null;
  accountErasureQueue = null;
  instagramGraphSyncQueue = null;
  postPageEdgePurgeQueue = null;
  followSyncQueue = null;
  atprotoRepoWritesQueue = null;
}
