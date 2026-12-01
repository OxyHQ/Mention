/**
 * The queues' sizes, published periodically by each process that runs workers,
 * whatever `QUEUE_ADMISSION_MODE` is: reading is all it does.
 */

import type { Queue } from 'bullmq';
import { logger } from '../utils/logger';
import { metrics } from '../utils/metrics';
import { countPending } from './capacity';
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
  const last = String(QUEUE_METRICS_SCAN_LIMIT - 1);
  const ids = [
    ...(await redis.lrange(queue.toKey('wait'), 0, last)),
    ...(await redis.lrange(queue.toKey('active'), 0, last)),
    ...(await redis.zrange(queue.toKey('delayed'), 0, last)),
    ...(await redis.zrange(queue.toKey('prioritized'), 0, last)),
  ];
  return ids.slice(0, QUEUE_METRICS_SCAN_LIMIT);
}

/**
 * Publish every queue's unfinished, delayed and failed jobs; for a queue whose
 * job data varies in size, the bytes of that data; and how close the fullest
 * bound is. Never rejects.
 */
export async function reportQueueMetrics(): Promise<void> {
  try {
    let fullest = 0;
    for (const queue of allQueues()) {
      const labels = { queue: queue.name };
      const pending = await countPending(queue);
      metrics.setGauge('queue_pending_jobs', pending, labels);
      metrics.setGauge('queue_delayed_jobs', await queue.getJobCountByTypes('delayed'), labels);
      metrics.setGauge('queue_failed_jobs', await queue.getJobCountByTypes('failed'), labels);
      const capacity = QUEUE_CAPACITY[queue.name];
      if (!capacity) continue;
      fullest = Math.max(fullest, pending / capacity.maxPending);
      const { payload } = capacity;
      if (!payload) continue;
      const held = await dataBytes(queue, await pendingIds(queue), payload.smallBytes);
      const failedIds = await getQueueConnection().zrange(
        queue.toKey('failed'),
        0,
        String(QUEUE_METRICS_SCAN_LIMIT - 1),
      );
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
