/**
 * Whether deliveries are overflowing to `federation_delivery_queue`
 * (`QUEUE_ADMISSION_MODE=enforce`). While they are, new ones follow them into the
 * table, which is drained oldest first: a delivery that passed the rows waiting
 * there could overtake the one it retracts, and would take the room they wait for.
 */

import type { Queue } from 'bullmq';
import { getQueueConnection } from './connection';

/** When the queue last refused a delivery; absent when none has to follow it. */
const overflowKey = (queue: Pick<Queue, 'toKey'>): string => queue.toKey('overflow-at');

/** The queue refused a delivery: the table now holds work. */
export async function beginDeliveryOverflow(queue: Pick<Queue, 'toKey'>): Promise<void> {
  await getQueueConnection().set(overflowKey(queue), Date.now());
}

/** True when a new delivery must follow the others to the table. */
export async function isDeliveryOverflowing(queue: Pick<Queue, 'toKey'>): Promise<boolean> {
  return (await getQueueConnection().exists(overflowKey(queue))) === 1;
}

/**
 * The table was found drained: end the overflow, unless the queue has refused a
 * delivery since `before`. Following the others to the table does not extend it,
 * or steady traffic would never let it end. A row still being written when it
 * ends is taken by the next drain, and newer deliveries may reach the queue first.
 */
export async function settleDeliveryOverflow(
  queue: Pick<Queue, 'toKey'>,
  before: number,
): Promise<void> {
  await getQueueConnection().eval(
    `local at = redis.call('get', KEYS[1])
if at and tonumber(at) <= tonumber(ARGV[1]) then return redis.call('del', KEYS[1]) end
return 0`,
    1,
    overflowKey(queue),
    before,
  );
}
