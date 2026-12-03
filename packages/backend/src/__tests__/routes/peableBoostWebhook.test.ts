import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createPeableBoostWebhookRoutes } from '../../routes/peableBoostWebhook.routes';

const signingSecret = 'whsec_local_fixture';
const reference = 'mention-boost:stable-checkout-key';
const session = { id: 'cs_test', client_reference_id: reference, payment_status: 'paid' };

function payload(type: string, object: unknown) {
  return JSON.stringify(
    {
      id: 'evt_test',
      object: 'event',
      livemode: false,
      type,
      created: Math.floor(Date.now() / 1000),
      api_version: '2026-12-01',
      request: { id: null, idempotency_key: null },
      data: { object },
    },
    null,
    2,
  );
}

function signature(body: string) {
  const timestamp = Math.floor(Date.now() / 1000);
  const mac = createHmac('sha256', signingSecret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

function setup(enabled = true) {
  const checkout = vi.fn(async (_key: string, _sessionId: string, _terminal: boolean) => {});
  const refund = vi.fn(async (_key: string, _refundId: string) => {});
  const app = express();
  app.use(
    '/webhooks',
    createPeableBoostWebhookRoutes({
      secret: () => (enabled ? signingSecret : undefined),
      checkout,
      refund,
    }),
  );
  app.use(express.json());
  function send(body: string, header = signature(body)) {
    return request(app)
      .post('/webhooks/peable/boost')
      .set('Content-Type', 'application/json')
      .set('Peable-Signature', header)
      .send(body);
  }
  return { send, checkout, refund };
}

describe('Peable Boost webhook intake', () => {
  it('gates intake when off and refuses a tampered body before dispatch', async () => {
    const body = payload('checkout.session.completed', session);
    const off = setup(false);
    await off.send(body).expect(404);
    expect(off.checkout).not.toHaveBeenCalled();

    const enabled = setup();
    await enabled.send(`${body} `, signature(body)).expect(400);
    expect(enabled.checkout).not.toHaveBeenCalled();
  });

  it('uses the exact signed session reference for an authoritative read', async () => {
    const { send, checkout } = setup();
    await send(payload('checkout.session.completed', session)).expect(204);
    expect(checkout).toHaveBeenLastCalledWith('stable-checkout-key', 'cs_test', true);
    await send(
      payload('checkout.session.completed', { ...session, payment_status: 'unpaid' }),
    ).expect(204);
    expect(checkout).toHaveBeenLastCalledWith('stable-checkout-key', 'cs_test', false);
  });

  it('allows provider redelivery after a failed settlement read', async () => {
    const { send, checkout } = setup();
    checkout.mockRejectedValueOnce(new Error('Payment not readable yet'));
    const body = payload('checkout.session.async_payment_succeeded', session);
    await send(body).expect(503);
    await send(body).expect(204);
    expect(checkout).toHaveBeenCalledTimes(2);
  });

  it('routes a bound refund update and ignores orders from another flow', async () => {
    const { send, checkout, refund } = setup();
    await send(
      payload('checkout.session.completed', { ...session, client_reference_id: 'other' }),
    ).expect(204);
    expect(checkout).not.toHaveBeenCalled();
    await send(
      payload('refund.updated', {
        id: 're_test',
        external_ref: 'mention-boost-withdrawal:withdrawal-key',
      }),
    ).expect(204);
    expect(refund).toHaveBeenCalledWith('withdrawal-key', 're_test');
  });
});
