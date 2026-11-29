/**
 * A full inbox queue answers the origin `503` with `Retry-After`, so it delivers
 * the activity again later.
 *
 * The inbox router belongs to `@oxy.so/federation`: it answers `202` once the
 * enqueue seam returns, and processes the activity in this process when the seam
 * returns false or throws. Neither is wanted for a full queue, so the seam
 * reports it handled and this middleware turns that request's answer into the
 * refusal.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestHandler } from 'express';
import { INBOX_RETRY_AFTER_SECONDS } from './constants';
import { enqueueInboxActivity } from './producers';
import { QueueFullError, type RefusalReason } from './queueFullError';
import type { InboxJobData } from './types';

const deliveries = new AsyncLocalStorage<{ refused?: RefusalReason }>();

/** Mount ahead of the inbox router. */
export const answerRefusedDeliveries: RequestHandler = (req, res, next) => {
  if (req.method !== 'POST') {
    next();
    return;
  }
  const delivery: { refused?: RefusalReason } = {};
  const send = res.json.bind(res);
  res.json = (body: unknown) => {
    if (!delivery.refused) return send(body);
    // Data no job may carry is refused for good; a full queue only for now.
    if (delivery.refused === 'payload-size') {
      res.status(413);
      return send({ error: 'Activity too large' });
    }
    res.status(503).set('Retry-After', String(INBOX_RETRY_AFTER_SECONDS));
    return send({ error: 'Inbox busy, deliver again later' });
  };
  deliveries.run(delivery, next);
};

/**
 * The router's enqueue seam. Outside a request there is nobody to refuse, so the
 * refusal is thrown to the caller.
 */
export async function enqueueInboxDelivery(job: InboxJobData): Promise<boolean> {
  try {
    return await enqueueInboxActivity(job);
  } catch (error) {
    const delivery = deliveries.getStore();
    if (!(error instanceof QueueFullError) || !delivery) throw error;
    delivery.refused = error.reason;
    return true;
  }
}
