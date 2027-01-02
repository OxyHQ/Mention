import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createPeableTipsWebhookRoutes } from '../../routes/peableTipsWebhook.routes';

const signingSecret = 'whsec_local_fixture';

function payload(type: string, object: unknown) {
  return JSON.stringify({
    id: 'evt_test',
    object: 'event',
    livemode: false,
    type,
    created: Math.floor(Date.now() / 1000),
    api_version: '2026-12-01',
    request: { id: null, idempotency_key: null },
    data: { object },
  });
}

function signature(body: string, secret = signingSecret, at = Math.floor(Date.now() / 1000)) {
  const mac = createHmac('sha256', secret).update(`${at}.${body}`).digest('hex');
  return `t=${at},v1=${mac}`;
}

function setup(enabled = true) {
  const handleSessionEvent = vi.fn(async (_sessionId: string) => {});
  const handleAccountEvent = vi.fn(async (_accountId: string) => {});
  const app = express();
  app.use(
    '/webhooks',
    createPeableTipsWebhookRoutes({
      secret: () => (enabled ? signingSecret : undefined),
      service: { handleSessionEvent, handleAccountEvent },
    }),
  );
  app.use(express.json());
  const send = (body: string, header = signature(body)) =>
    request(app)
      .post('/webhooks/peable/tips')
      .set('Content-Type', 'application/json')
      .set('Peable-Signature', header)
      .send(body);
  return { send, handleSessionEvent, handleAccountEvent };
}

describe('Peable tips webhook intake', () => {
  it('is absent until a signing secret is configured', async () => {
    const { send, handleSessionEvent } = setup(false);
    await send(payload('checkout.session.completed', { id: 'cs_test' })).expect(404);
    expect(handleSessionEvent).not.toHaveBeenCalled();
  });

  it('refuses a missing, wrong, tampered or stale signature before any read', async () => {
    const { send, handleSessionEvent, handleAccountEvent } = setup();
    const body = payload('checkout.session.completed', { id: 'cs_test' });
    await request(express().use(createPeableTipsWebhookRoutes({ secret: () => signingSecret })))
      .post('/peable/tips')
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(400);
    await send(body, signature(body, 'whsec_other')).expect(400);
    await send(`${body} `, signature(body)).expect(400);
    await send(body, signature(body, signingSecret, Math.floor(Date.now() / 1000) - 3_600)).expect(
      400,
    );
    expect(handleSessionEvent).not.toHaveBeenCalled();
    expect(handleAccountEvent).not.toHaveBeenCalled();
  });

  it('reads the checkout session named by each settlement event', async () => {
    const { send, handleSessionEvent } = setup();
    for (const type of [
      'checkout.session.completed',
      'checkout.session.async_payment_succeeded',
      'checkout.session.async_payment_failed',
      'checkout.session.expired',
    ]) {
      await send(payload(type, { id: 'cs_test123', payment_status: 'paid' })).expect(204);
    }
    expect(handleSessionEvent).toHaveBeenCalledTimes(4);
    expect(handleSessionEvent).toHaveBeenLastCalledWith('cs_test123');
  });

  it('reads the connected account named by an account update', async () => {
    const { send, handleAccountEvent } = setup();
    await send(
      payload('connected_account.updated', { id: 'ca_abc', faircoin: { status: 'active' } }),
    ).expect(204);
    expect(handleAccountEvent).toHaveBeenCalledWith('ca_abc');
  });

  it('acknowledges and ignores events that are not about tips, or carry no usable id', async () => {
    const { send, handleSessionEvent, handleAccountEvent } = setup();
    await send(payload('payment_intent.succeeded', { id: 'pi_1' })).expect(204);
    await send(payload('checkout.session.completed', { id: 'not-a-session' })).expect(204);
    await send(payload('checkout.session.completed', {})).expect(204);
    await send(payload('connected_account.updated', { id: 'cs_wrong' })).expect(204);
    expect(handleSessionEvent).not.toHaveBeenCalled();
    expect(handleAccountEvent).not.toHaveBeenCalled();
  });

  it('asks Peable to redeliver when the read fails, and accepts the redelivery', async () => {
    const { send, handleSessionEvent } = setup();
    handleSessionEvent.mockRejectedValueOnce(new Error('Peable not readable yet'));
    const body = payload('checkout.session.async_payment_succeeded', { id: 'cs_test' });
    await send(body).expect(503);
    await send(body).expect(204);
    expect(handleSessionEvent).toHaveBeenCalledTimes(2);
  });
});
