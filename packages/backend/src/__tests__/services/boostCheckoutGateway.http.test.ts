import { OxyServer } from '@oxy.so/core/server';
import { MENTION_SERVICE_APPLICATION_ID } from '@oxy.so/mention-contracts';
import express, { type Request } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clearRuntimeOxyClient, setRuntimeOxyClient } from '../../runtime/oxyClient';
import { oxyBoostCheckoutGateway } from '../../services/monetization/promotion/checkoutGateway';

const payer = 'original-payer';
const operationKey = 'mention-operation';
const checkoutUrl = 'https://checkout.invalid/b/order#private-checkout-capability';
const token = `e30.${Buffer.from(JSON.stringify({ aud: 'oxy-api', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.fixture`;
const checkout = {
  postId: 'original-post',
  amount: 5.01,
  currency: 'EUR',
  political: false,
  idempotencyKey: operationKey,
  review: {
    immediateStart: true,
    termsVersion: 'mention-boost-1',
    amountMinorUnits: 501,
    currency: 'EUR',
  },
} as const;
const paidAt = '2026-12-01T10:00:00.000Z';
const settled = {
  state: 'fulfilled',
  intentId: '019abcde-9abc-7def-8abc-0123456789ab',
  accountId: payer,
  operationKey,
  postId: checkout.postId,
  amount: checkout.amount,
  currency: 'EUR',
  paidAt,
  withdrawalDeadline: '2026-12-15T10:00:00.000Z',
};
const withdrawal = {
  operationKey,
  withdrawalId: 'mention-withdrawal',
  requestedAt: '2026-12-02T10:00:00.000Z',
  undeliveredAmountMicros: 4_997_000,
};
const review = {
  currency: 'EUR',
  termsVersion: checkout.review.termsVersion,
  minAmountMinorUnits: 500,
  maxAmountMinorUnits: 50_000,
};
const recorded: { method: string; path: string; payer?: string; body: unknown }[] = [];
let server: Server;
let checkoutFailure = false;
let substitutedAttribution = false;
let malformedSettlement = false;

beforeAll(async () => {
  const api = express();
  api.use(express.json());
  api.post('/auth/service-token/workload/challenge', (_req, res) => res.json({ nonce: 'fixture' }));
  api.post('/auth/service-token/workload', (req, res) => {
    expect(req.body.protocolVersion).toBe(2);
    // Oxy assumes oxy-api when the SDK omits its default audience.
    expect(req.body.audience ?? 'oxy-api').toBe('oxy-api');
    expect(req.body).not.toHaveProperty('scopes');
    expect(req.body.provider).toBe('aws-iam');
    expect(req.body.attestation.headers.authorization).toContain('Credential=ASIA_TEST/');
    res.json({ token, expiresIn: 300 });
  });
  api.use('/billing/mention-boost', (req: Request, res, next) => {
    expect(req.header('authorization')).toBe(`Bearer ${token}`);
    expect(req.header('x-oxy-requester-id')).toBeUndefined();
    expect(req.header('x-oxy-task-id')).toBeUndefined();
    expect(req.header('x-oxy-capability-ticket')).toBeUndefined();
    recorded.push({
      method: req.method,
      path: req.path,
      payer: req.header('x-oxy-user-id'),
      body: req.body,
    });
    if (req.header('x-oxy-user-id') !== payer) {
      res.status(403).json({ error: 'FORBIDDEN' });
      return;
    }
    next();
  });
  api.get('/billing/mention-boost/checkout', (_req, res) => res.json(review));
  api.post('/billing/mention-boost/checkout', (_req, res) => {
    if (checkoutFailure) {
      res.status(403).json({ error: 'BILLING_EMAIL_REQUIRED', internal: checkoutUrl });
      return;
    }
    const { paidAt: _paidAt, withdrawalDeadline: _deadline, ...bound } = settled;
    res.json({ ...bound, state: 'pending', checkoutUrl });
  });
  api.get('/billing/mention-boost/checkout/:key', (req, res) => {
    if (req.params.key !== operationKey) {
      res.status(404).json({ error: 'CHECKOUT_NOT_FOUND' });
      return;
    }
    res.json({
      ...settled,
      accountId: substitutedAttribution ? 'someone-else' : payer,
      paidAt: malformedSettlement ? undefined : settled.paidAt,
    });
  });
  api.post('/billing/mention-boost/withdrawals', (_req, res) => {
    const { undeliveredAmountMicros: _undelivered, ...ids } = withdrawal;
    res.json({ ...ids, state: 'pending', currency: 'EUR', refundAmountMinorUnits: 500 });
  });
  server = api.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  setRuntimeOxyClient(
    new OxyServer({
      baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      applicationId: MENTION_SERVICE_APPLICATION_ID,
      workloadCredentials: async () => ({
        AccessKeyId: 'ASIA_TEST',
        SecretAccessKey: 'fixture-only',
        Token: 'temporary-test',
      }),
    }),
  );
});

beforeEach(() => {
  recorded.length = 0;
  checkoutFailure = false;
  substitutedAttribution = false;
  malformedSettlement = false;
});

afterAll(async () => {
  clearRuntimeOxyClient();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

describe('Oxy Boost gateway', () => {
  it('uses the workload acting-for lane to review, start, poll, and report a withdrawal', async () => {
    expect(await oxyBoostCheckoutGateway.readReview(payer)).toEqual(review);
    expect(await oxyBoostCheckoutGateway.start(payer, checkout)).toMatchObject({
      state: 'pending',
      operationKey,
      checkoutUrl,
    });
    expect(await oxyBoostCheckoutGateway.read(payer, operationKey)).toEqual(settled);
    expect(await oxyBoostCheckoutGateway.withdraw(payer, withdrawal)).toMatchObject({
      state: 'pending',
      refundAmountMinorUnits: 500,
    });
    expect(recorded).toEqual([
      { method: 'GET', path: '/checkout', payer, body: undefined },
      { method: 'POST', path: '/checkout', payer, body: checkout },
      { method: 'GET', path: `/checkout/${operationKey}`, payer, body: undefined },
      { method: 'POST', path: '/withdrawals', payer, body: withdrawal },
    ]);
  });

  it('preserves documented failures and drops raw checkout capability data', async () => {
    checkoutFailure = true;
    const failure = await oxyBoostCheckoutGateway
      .start(payer, checkout)
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ status: 403, code: 'BILLING_EMAIL_REQUIRED' });
    expect(JSON.stringify(failure)).not.toContain(checkoutUrl);
    await expect(oxyBoostCheckoutGateway.read(payer, 'missing-operation')).rejects.toMatchObject({
      status: 404,
      code: 'CHECKOUT_NOT_FOUND',
    });
  });

  it('rejects settlements with a different payer or missing paid evidence', async () => {
    substitutedAttribution = true;
    await expect(oxyBoostCheckoutGateway.read(payer, operationKey)).rejects.toMatchObject({
      status: 503,
      code: 'payment_unavailable',
    });
    substitutedAttribution = false;
    malformedSettlement = true;
    await expect(oxyBoostCheckoutGateway.read(payer, operationKey)).rejects.toMatchObject({
      status: 503,
      code: 'payment_unavailable',
    });
  });
});
