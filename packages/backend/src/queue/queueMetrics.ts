/**
 * Shared queue sizes, reported once a minute across workers, whatever
 * `QUEUE_ADMISSION_MODE` is.
 */

import type { Queue } from 'bullmq';
import { logger } from '../utils/logger';
import { metrics } from '../utils/metrics';
import { PENDING_JOB_TYPES } from './capacity';
import { getQueueConnection } from './connection';
import { QUEUE_CAPACITY, QUEUE_METRICS_INTERVAL_MS, QUEUE_METRICS_SCAN_LIMIT } from './constants';
import {
  getAccountErasureQueue,
  getDeliveryQueue,
  getFollowSyncQueue,
  getInboxQueue,
  getInstagramGraphSyncQueue,
  getMediaMetadataEnrichQueue,
  getPeriodicQueue,
  getPostPageEdgePurgeQueue,
  getSharingCleanupQueue,
  getSubscriberNotificationQueue,
} from './queues';

/** Commands sent to Redis together while data sizes are read. */
const SCAN_BATCH = 500;

function allQueues(): Queue[] {
  return [
    getInboxQueue(),
    getDeliveryQueue(),
    getPeriodicQueue(),
    getSharingCleanupQueue(),
    getMediaMetadataEnrichQueue(),
    getSubscriberNotificationQueue(),
    getAccountErasureQueue(),
    getInstagramGraphSyncQueue(),
    getPostPageEdgePurgeQueue(),
    getFollowSyncQueue(),
  ].filter((queue) => queue !== null) as Queue[];
}

/** The data sizes of these jobs: their sum, and the sum of those over `smallBytes`. */
async function dataBytes(
  queue: Queue,
  ids: readonly string[],
  smallBytes: number,
): Promise<{ all: number; large: number }> {
  const sizes = { all: 0, large: 0 };
  for (let start = 0; start < ids.length; start += SCAN_BATCH) {
    const pipeline = getQueueConnection().pipeline();
    for (const id of ids.slice(start, start + SCAN_BATCH)) {
      pipeline.hstrlen(queue.toKey(id), 'data');
    }
    for (const [, reply] of (await pipeline.exec()) ?? []) {
      const bytes = Number(reply) || 0;
      sizes.all += bytes;
      if (bytes > smallBytes) sizes.large += bytes;
    }
  }
  return sizes;
}

async function pendingIds(queue: Queue): Promise<string[]> {
  const redis = getQueueConnection();
  const ids: string[] = [];
  for (const type of PENDING_JOB_TYPES) {
    const remaining = QUEUE_METRICS_SCAN_LIMIT - ids.length;
    if (remaining === 0) break;
    const key = queue.toKey(type === 'waiting' ? 'wait' : type);
    const next =
      type === 'waiting' || type === 'active'
        ? await redis.lrange(key, 0, remaining - 1)
        : await redis.zrange(key, 0, String(remaining - 1));
    ids.push(...next);
  }
  return ids;
}

/**
 * Publish every queue's unfinished, delayed and failed jobs; for a queue whose
 * job data varies in size, the bytes of that data; and how close the fullest
 * bound is. Never rejects.
 */
export async function reportQueueMetrics(): Promise<void> {
  try {
    // Queue Redis is shared by the workers even when the app cache is separate.
    // Claim a wall-clock interval, so workers with offset timers cannot repeat
    // its scan and a failed worker leaves the following interval available.
    const interval = Math.floor(Date.now() / QUEUE_METRICS_INTERVAL_MS);
    const claimed = await getQueueConnection().set(
      `mention:queue-metrics:${interval}`,
      '1',
      'PX',
      2 * QUEUE_METRICS_INTERVAL_MS,
      'NX',
    );
    if (claimed !== 'OK') return;

    let fullest = 0;
    for (const queue of allQueues()) {
      const labels = { queue: queue.name };
      const counts = await queue.getJobCounts(...PENDING_JOB_TYPES, 'failed');
      const pending = PENDING_JOB_TYPES.reduce((total, type) => total + counts[type], 0);
      metrics.setGauge('queue_pending_jobs', pending, labels);
      metrics.setGauge('queue_delayed_jobs', counts.delayed, labels);
      metrics.setGauge('queue_failed_jobs', counts.failed, labels);
      const capacity = QUEUE_CAPACITY[queue.name];
      if (!capacity) continue;
      fullest = Math.max(fullest, pending / capacity.maxPending);
      const { payload } = capacity;
      if (!payload) continue;
      const held = await dataBytes(
        queue,
        pending > 0 ? await pendingIds(queue) : [],
        payload.smallBytes,
      );
      const failedIds =
        counts.failed > 0
          ? await getQueueConnection().zrange(
              queue.toKey('failed'),
              0,
              String(QUEUE_METRICS_SCAN_LIMIT - 1),
            )
          : [];
      const failed = await dataBytes(queue, failedIds, payload.smallBytes);
      metrics.setGauge('queue_pending_data_bytes', held.all, labels);
      metrics.setGauge('queue_pending_large_bytes', held.large, labels);
      metrics.setGauge('queue_failed_data_bytes', failed.all, labels);
      fullest = Math.max(fullest, held.large / payload.budgetBytes);
    }
    metrics.setGauge('queue_fill_percent_max', Math.round(fullest * 100));
  } catch (error) {
    logger.warn('[Queue] could not read the queue sizes', { error });
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let reporting = false;

export function startQueueMetrics(): void {
  if (timer) return;
  timer = setInterval(() => {
    // A disconnected queue holds commands: one report waits at a time.
    if (reporting) return;
    reporting = true;
    void reportQueueMetrics().finally(() => {
      reporting = false;
    });
  }, QUEUE_METRICS_INTERVAL_MS);
  timer.unref?.();
}

export function stopQueueMetrics(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
