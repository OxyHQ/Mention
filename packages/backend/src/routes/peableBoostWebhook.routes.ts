import { WEBHOOK_SIGNATURE_HEADER, WebhooksResource } from '@peable.to/sdk';
import { raw, Router } from 'express';
import { z } from 'zod';
import { config, MtnConfig } from '../config';
import {
  acceptBoostCheckoutEvent,
  acceptBoostRefundEvent,
} from '../services/monetization/promotion/boostPayments';
import { peableBoostCheckoutGateway } from '../services/monetization/promotion/peableBoostGateway';
import { logger } from '../utils/logger';

const checkoutEvents = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
]);
const refundEvents = new Set(['refund.created', 'refund.updated', 'refund.failed']);
const boostSession = z.object({
  id: z.string().regex(/^cs_[A-Za-z0-9_]+$/),
  client_reference_id: z.string().regex(/^mention-boost:[A-Za-z0-9_-]{8,160}$/),
  payment_status: z.string(),
});
const boostRefund = z.object({
  id: z.string().regex(/^re_[A-Za-z0-9_]+$/),
  external_ref: z.string().regex(/^mention-boost-withdrawal:[A-Za-z0-9_-]{8,160}$/),
});
const verifier = new WebhooksResource();

export function createPeableBoostWebhookRoutes({
  secret = () => (MtnConfig.promotion.enabled ? config.boostPayments.webhookSecret : undefined),
  checkout = (key: string, sessionId: string, expectTerminal: boolean) =>
    acceptBoostCheckoutEvent(peableBoostCheckoutGateway, key, sessionId, expectTerminal),
  refund = (withdrawalId: string, refundId: string) =>
    acceptBoostRefundEvent(peableBoostCheckoutGateway, withdrawalId, refundId),
} = {}) {
  const router = Router();
  router.post(
    '/peable/boost',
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
          const session = boostSession.safeParse(event.data.object);
          if (session.success) {
            const { id, client_reference_id: reference, payment_status: status } = session.data;
            const expectTerminal = event.type !== 'checkout.session.completed' || status === 'paid';
            await checkout(reference.slice('mention-boost:'.length), id, expectTerminal);
          }
        } else if (refundEvents.has(event.type)) {
          const payment = boostRefund.safeParse(event.data.object);
          if (payment.success)
            await refund(
              payment.data.external_ref.slice('mention-boost-withdrawal:'.length),
              payment.data.id,
            );
        }
      } catch {
        logger.warn('Peable Boost event needs redelivery');
        return res.sendStatus(503);
      }
      return res.sendStatus(204);
    },
  );
  return router;
}
