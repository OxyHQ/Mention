/** The queues' sizes, published periodically by each process that runs workers. */

import type { Queue } from 'bullmq';
import { logger } from '../utils/logger';
import { metrics } from '../utils/metrics';
import { countPending, payloadKeys } from './capacity';
import { getQueueConnection } from './connection';
import { QUEUE_CAPACITY, QUEUE_METRICS_INTERVAL_MS } from './constants';
import {
  getAccountErasureQueue,
  getDeliveryQueue,
  getInboxQueue,
  getInstagramGraphSyncQueue,
  getMediaMetadataEnrichQueue,
  getPeriodicQueue,
  getPostPageEdgePurgeQueue,
  getSharingCleanupQueue,
  getSubscriberNotificationQueue,
} from './queues';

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
  ].filter((queue) => queue !== null) as Queue[];
}

/**
 * Publish every queue's unfinished and failed jobs, the bytes of its large job
 * data, and how close the fullest of those is to its bound. Never rejects.
 */
export async function reportQueueMetrics(): Promise<void> {
  try {
    let fullest = 0;
    for (const queue of allQueues()) {
      const pending = await countPending(queue);
      const failed = await queue.getJobCountByTypes('failed');
      metrics.setGauge('queue_pending_jobs', pending, { queue: queue.name });
      metrics.setGauge('queue_failed_jobs', failed, { queue: queue.name });
      const capacity = QUEUE_CAPACITY[queue.name];
      if (!capacity) continue;
      fullest = Math.max(fullest, pending / capacity.maxPending);
      if (!capacity.payload) continue;
      const bytes = Number((await getQueueConnection().get(payloadKeys(queue).total)) ?? 0);
      metrics.setGauge('queue_payload_bytes', bytes, { queue: queue.name });
      fullest = Math.max(fullest, bytes / capacity.payload.budgetBytes);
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
