import { WEBHOOK_SIGNATURE_HEADER, WebhooksResource } from '@peable.to/sdk';
import { raw, Router } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { tipService, type TipService } from '../services/tips/tipService';
import { TIPS_WEBHOOK_EVENTS } from '../services/tips/tipWebhookEvents';
import { logger } from '../utils/logger';

/**
 * `POST /webhooks/peable/tips`: Peable's signed events about creator tips (docs/tips.md).
 *
 * The signature covers the RAW bytes, so this is mounted ahead of the JSON parser (`app.ts`). The body only says
 * WHAT to read: the tip service re-reads the checkout session from Peable and acts on that, never on the payload,
 * so a replayed or late delivery cannot restore a state the tip has since left. A failure answers 503 and Peable
 * redelivers; everything that is not ours answers 204, `connected_account.updated` included (an endpoint made
 * before creators stopped linking is still subscribed to it).
 */
const checkoutEvents = new Set<string>(TIPS_WEBHOOK_EVENTS);
const sessionObject = z.object({ id: z.string().regex(/^cs_[A-Za-z0-9_]+$/) });
const verifier = new WebhooksResource();

export function createPeableTipsWebhookRoutes({
  secret = () => config.tipPayments.webhookSecret,
  service = tipService,
}: {
  secret?: () => string | undefined;
  service?: Pick<TipService, 'handleSessionEvent'>;
} = {}) {
  const router = Router();
  router.post(
    '/peable/tips',
    raw({ type: 'application/json', limit: '128kb' }),
    async (req, res) => {
      const signingSecret = secret();
      if (!signingSecret) return res.sendStatus(404);
      const signature = req.header(WEBHOOK_SIGNATURE_HEADER);
      if (!signature || !Buffer.isBuffer(req.body)) return res.sendStatus(400);
      let event: ReturnType<WebhooksResource['constructEvent']>;
      try {
        event = verifier.constructEvent(req.body, signature, signingSecret);
      } catch {
        return res.sendStatus(400);
      }

      try {
        if (checkoutEvents.has(event.type)) {
          const session = sessionObject.safeParse(event.data.object);
          if (session.success) await service.handleSessionEvent(session.data.id);
        }
      } catch {
        logger.warn('[Tips] A Peable tip event needs redelivery');
        return res.sendStatus(503);
      }
      return res.sendStatus(204);
    },
  );
  return router;
}
