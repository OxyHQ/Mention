import type { CheckoutSession, CreateCheckoutSessionParams } from '@peable.to/sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceBoostCheckout, findBoostCheckout } from '../../db/promotions/potRepository';
import type { BoostCreditClient } from '../../services/monetization/promotion/boostCredit';
import {
  BoostCheckoutError,
  type BoostCheckoutRequest,
} from '../../services/monetization/promotion/checkoutGateway';
import { createPeableBoostGateway } from '../../services/monetization/promotion/peableBoostGateway';

vi.mock('../../db/promotions/potRepository', () => ({
  advanceBoostCheckout: vi.fn(),
  findBoostCheckout: vi.fn(),
}));

const payer = 'original-payer';
const key = 'mention-operation';
const postId = 'original-post';
const sessionId = 'cs_test';
const paymentId = 'pi_test';
const now = new Date();
const settings = {
  merchantId: 'merch_test',
  productId: 'prod_boost',
  mode: 'test',
  returnUrl: 'https://mention.earth/',
  taxCode: 'txcd_test',
  termsVersion: 'mention-boost-1',
};
const checkout: BoostCheckoutRequest = {
  postId,
  amount: 10,
  currency: 'EUR',
  political: false,
  idempotencyKey: key,
  review: {
    immediateStart: true,
    termsVersion: settings.termsVersion,
    amountMinorUnits: 1000,
    currency: 'EUR',
  },
};
type Order = NonNullable<Awaited<ReturnType<typeof findBoostCheckout>>>;
type Receipt = Awaited<ReturnType<BoostCreditClient['consumeCredit']>>;
let order: Order;
let receipt: Receipt;
let session: CheckoutSession | undefined;
const payment = {
  id: paymentId,
  merchant_id: settings.merchantId,
  livemode: false,
  connected_account: null,
  on_behalf_of: null,
  transfer_data: null,
  application_fee_amount: null,
  rail: 'card',
  amount_received: '600',
  currency: 'EUR',
  metadata: { mention_boost_key: key, mention_post_id: postId },
  status: 'succeeded',
};
/** The session as Peable answers it with its payment expanded. */
function withPayment(
  current: CheckoutSession,
  change: Partial<typeof payment>,
  status = current.status,
) {
  return { ...current, status, payment_intent: { ...payment, ...change } } as CheckoutSession;
}
const sessions = {
  create: vi.fn(async (request: CreateCheckoutSessionParams) => {
    session = {
      id: sessionId,
      mode: 'payment',
      ui_mode: 'embedded',
      status: 'open',
      payment_status: 'unpaid',
      livemode: false,
      expires_at: request.expires_at,
      connected_account: null,
      currency: 'EUR',
      amount_subtotal: String(receipt.checkoutAmountMinorUnits),
      amount_total: String(receipt.checkoutAmountMinorUnits),
      automatic_tax: { enabled: true, status: null },
      client_reference_id: request.client_reference_id,
      metadata: request.metadata,
      payment_intent: null,
      client_secret: `${sessionId}_secret_fixture`,
    } as CheckoutSession;
    return session;
  }),
  retrieve: vi.fn(async (_id: string, _params: { expand: string[] }) => session),
};
const refunds = {
  create: vi.fn(async (request: { external_ref: string; amount: string }) => ({
    status: 'succeeded',
    external_ref: request.external_ref,
    amount: request.amount,
    currency: 'EUR',
    payment_intent: paymentId,
    livemode: false,
  })),
};
const provider = {
  products: {
    retrieve: vi.fn(async () => ({
      id: settings.productId,
      active: true,
      livemode: false,
      tax_code: settings.taxCode,
    })),
  },
  checkout: { sessions },
  refunds,
  dispose: vi.fn(),
};
const openProvider = vi.fn(
  () => provider as unknown as ReturnType<Parameters<typeof createPeableBoostGateway>[1]>,
);
const credit: BoostCreditClient = {
  readCredit: vi.fn(async () => ({
    remainingAmountMinorUnits: receipt.creditAmountMinorUnits,
    billingPeriodId: receipt.billingPeriodId,
    periodEndsAt: null,
    currency: 'EUR',
  })),
  consumeCredit: vi.fn(async () => receipt),
  resolveCredit: vi.fn(async (_payer, { outcome }) => {
    receipt = { ...receipt, state: outcome === 'paid' ? 'settled' : 'released' };
    return receipt;
  }),
};
const gateway = createPeableBoostGateway(
  credit,
  openProvider,
  () => settings,
  () => now,
);

beforeEach(() => {
  vi.clearAllMocks();
  order = {
    id: 'contribution',
    postId,
    contributorOxyUserId: payer,
    authorOxyUserId: 'author',
    amountFair: null,
    amountMinor: 1000,
    currency: 'EUR',
    political: false,
    checkoutKey: key,
    consentAt: now,
    immediateStartAcknowledged: true,
    termsVersion: settings.termsVersion,
    operationKey: null,
    status: 'pending_payment',
    paymentRef: null,
    checkoutContext: null,
    createdAt: now,
    updatedAt: now,
  };
  receipt = {
    checkoutKey: key,
    consumptionId: 'credit-consumption',
    billingPeriodId: 'business-period',
    creditAmountMinorUnits: 400,
    checkoutAmountMinorUnits: 600,
    currency: 'EUR',
    state: 'held',
  };
  session = undefined;
  vi.mocked(findBoostCheckout).mockImplementation(async (account, operation) =>
    account === payer && operation === key ? order : undefined,
  );
  vi.mocked(advanceBoostCheckout).mockImplementation(
    async (prior, context, status = 'pending_payment') => {
      if (prior !== order) return undefined;
      order = { ...order, status, checkoutContext: context };
      return order;
    },
  );
});

async function markPaid() {
  const started = await gateway.start(payer, checkout);
  if (!session) throw new Error('Expected Peable session');
  session = {
    ...session,
    status: 'complete',
    payment_status: 'paid',
    automatic_tax: { enabled: true, status: 'complete' },
  };
  session = withPayment(session, {});
  return started;
}

describe('direct Peable Boost gateway', () => {
  it('fails closed without configuration or its own product', async () => {
    const unavailable = createPeableBoostGateway(credit, openProvider, () => ({}));
    await expect(unavailable.readReview(payer)).rejects.toMatchObject({ status: 503 });
    expect(openProvider).not.toHaveBeenCalled();
    provider.products.retrieve.mockResolvedValueOnce({
      id: settings.productId,
      active: true,
      livemode: false,
      tax_code: 'txcd_other',
    });
    await expect(gateway.start(payer, checkout)).rejects.toMatchObject({ status: 503 });
    expect(credit.consumeCredit).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('recovers a session whose create answer was lost by repeating the same request', async () => {
    sessions.retrieve.mockRejectedValueOnce(new Error('connection reset'));
    await expect(gateway.start(payer, checkout)).rejects.toMatchObject({ status: 503 });
    expect(order.checkoutContext?.sessionId).toBeUndefined();
    await gateway.start(payer, checkout);
    expect(sessions.create.mock.calls[0]).toEqual(sessions.create.mock.calls[1]);
    expect(order.checkoutContext?.sessionId).toBe(sessionId);
  });

  it('freezes credit first, opens only the remainder and settles the hold after verified payment', async () => {
    expect(await markPaid()).toMatchObject({
      state: 'pending',
      checkout: { checkoutAmountMinorUnits: 600, clientSecret: `${sessionId}_secret_fixture` },
    });
    expect(credit.consumeCredit).toHaveBeenCalledWith(payer, {
      checkoutKey: key,
      billingPeriodId: 'business-period',
      amountMinorUnits: 1000,
      currency: 'EUR',
    });
    expect(order.checkoutContext?.funding).toMatchObject({
      consumptionId: 'credit-consumption',
      creditAmountMinorUnits: 400,
      checkoutAmountMinorUnits: 600,
    });
    expect(sessions.create).toHaveBeenCalledOnce();
    const createPayload = sessions.create.mock.calls[0]?.[0];
    expect(createPayload).toMatchObject({
      mode: 'payment',
      ui_mode: 'embedded',
      automatic_tax: { enabled: true },
      billing_address_collection: 'required',
      line_items: [
        {
          price_data: {
            product: settings.productId,
            unit_amount: '600',
            tax_behavior: 'inclusive',
          },
        },
      ],
    });
    expect(createPayload.metadata).toMatchObject({
      mention_post_id: postId,
      oxy_product_id: 'mention_boost',
      oxy_offer_id: 'mention_boost',
    });
    expect(createPayload.payment_intent_data?.metadata).toMatchObject({
      mention_boost_key: key,
      mention_post_id: postId,
      oxy_product_id: 'mention_boost',
      oxy_offer_id: 'mention_boost',
    });
    expect(createPayload).not.toHaveProperty('connected_account');
    expect(createPayload).not.toHaveProperty('customer');
    expect(sessions.retrieve).toHaveBeenCalledWith(sessionId, { expand: ['payment_intent'] });
    expect(vi.mocked(credit.consumeCredit).mock.invocationCallOrder[0]).toBeLessThan(
      sessions.create.mock.invocationCallOrder[0],
    );
    expect(credit.resolveCredit).not.toHaveBeenCalled();
    expect(await gateway.read(payer, key)).toMatchObject({
      state: 'fulfilled',
      intentId: paymentId,
      operationKey: key,
      accountId: payer,
      postId,
      amount: 10,
    });
    expect(credit.resolveCredit).toHaveBeenCalledWith(payer, { checkoutKey: key, outcome: 'paid' });
  });

  it('handles a fully covered Boost without creating a Peable session', async () => {
    receipt = {
      ...receipt,
      creditAmountMinorUnits: 1000,
      checkoutAmountMinorUnits: 0,
      state: 'settled',
    };
    const result = await gateway.start(payer, checkout);
    expect(result).toMatchObject({ state: 'fulfilled', amount: 10 });
    expect(result).not.toHaveProperty('checkout');
    order = { ...order, status: 'paid', paymentRef: result.intentId };
    expect(
      await gateway.withdraw(payer, {
        operationKey: key,
        withdrawalId: 'credit-withdrawal',
        undeliveredAmountMicros: 10_000_000,
        requestedAt: now.toISOString(),
      }),
    ).toMatchObject({ state: 'refunded', refundAmountMinorUnits: 0 });
    expect(refunds.create).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
    expect(credit.resolveCredit).not.toHaveBeenCalled();
  });

  it('retires a key rejected before any debit when the billing period changes', async () => {
    vi.mocked(credit.consumeCredit).mockRejectedValueOnce(
      new BoostCheckoutError('BOOST_CREDIT_PERIOD_CHANGED'),
    );
    await expect(gateway.start(payer, checkout)).rejects.toMatchObject({
      code: 'BOOST_CREDIT_PERIOD_CHANGED',
    });
    expect(order.status).toBe('canceled');
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('never opens Peable if the original credit read rejects the checkout currency', async () => {
    vi.mocked(credit.readCredit).mockRejectedValueOnce(
      new BoostCheckoutError('BOOST_CREDIT_CURRENCY_MISMATCH'),
    );
    await expect(gateway.start(payer, checkout)).rejects.toMatchObject({
      status: 409,
      code: 'BOOST_CREDIT_CURRENCY_MISMATCH',
    });
    expect(credit.consumeCredit).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('replays the original consume after a lost response and submits zero-credit orders too', async () => {
    receipt = {
      ...receipt,
      billingPeriodId: null,
      creditAmountMinorUnits: 0,
      checkoutAmountMinorUnits: 1000,
      state: 'settled',
    };
    vi.mocked(credit.consumeCredit).mockRejectedValueOnce(new BoostCheckoutError());
    await expect(gateway.start(payer, checkout)).rejects.toMatchObject({ status: 503 });
    expect(sessions.create).not.toHaveBeenCalled();
    const status = await gateway.start(payer, checkout);
    expect(status.state).toBe('pending');
    const calls = vi.mocked(credit.consumeCredit).mock.calls;
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[1]?.[1].billingPeriodId).toBeNull();
    expect(sessions.create).toHaveBeenCalledOnce();
  });

  it('releases a held allocation only after a bound Peable session expires unpaid', async () => {
    await gateway.start(payer, checkout);
    if (!session) throw new Error('Expected Peable session');
    session = withPayment(session, { status: 'processing' }, 'expired');
    expect((await gateway.read(payer, key)).state).toBe('pending');
    expect(credit.resolveCredit).not.toHaveBeenCalled();
    session = withPayment(session, { status: 'canceled' });
    expect((await gateway.read(payer, key)).state).toBe('closed');
    expect(credit.resolveCredit).toHaveBeenCalledWith(payer, {
      checkoutKey: key,
      outcome: 'never_paid',
    });
    expect((await gateway.read(payer, key)).state).toBe('closed');
    expect(sessions.create).toHaveBeenCalledOnce();
  });

  it('rejects mismatched settled payments before resolving credit', async () => {
    await markPaid();
    if (!session) throw new Error('Expected Peable session');
    session = withPayment(session, { amount_received: '601' });
    await expect(gateway.read(payer, key)).rejects.toMatchObject({ status: 503 });
    expect(credit.resolveCredit).not.toHaveBeenCalled();
    await expect(gateway.read('someone-else', key)).rejects.toMatchObject({ status: 404 });
  });

  it('refunds the proportional card-funded remainder idempotently and never restores credit', async () => {
    await markPaid();
    await gateway.read(payer, key);
    order = { ...order, status: 'paid', paymentRef: paymentId };
    const withdrawal = {
      operationKey: key,
      withdrawalId: 'withdrawal',
      undeliveredAmountMicros: 5_000_000,
      requestedAt: now.toISOString(),
    };
    expect(await gateway.withdraw(payer, withdrawal)).toMatchObject({
      state: 'refunded',
      refundAmountMinorUnits: 300,
    });
    await gateway.withdraw(payer, withdrawal);
    expect(refunds.create.mock.calls[0]).toEqual(refunds.create.mock.calls[1]);
    expect(refunds.create.mock.calls[0]?.[0]).toMatchObject({
      amount: '300',
      payment_intent: paymentId,
    });
    expect(credit.resolveCredit).toHaveBeenCalledOnce();
  });
});
