import { peableForOxyService } from '@peable.to/sdk';
import { z } from 'zod';
import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import { advanceBoostCheckout, findBoostCheckout } from '../../../db/promotions/potRepository';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';
import { type BoostCreditClient, oxyBoostCreditClient } from './boostCredit';
import {
  BOOST_WITHDRAWAL_WINDOW_MS,
  boostRefundAmount,
  boostTermsVersion,
  BoostCheckoutError,
  type BoostCheckoutContext,
  type BoostCheckoutGateway,
} from './checkoutGateway';

import {
  assertMerchant,
  assertPaid,
  assertSession,
  type BoostCheckoutOrder as Order,
  type PeableBoostProvider as Provider,
  payerCustomer,
  reference,
  sessionPayment,
  findPeableSession,
  createPeableSession,
} from './peableBoostProvider';

const configurationSchema = z.object({
  merchantId: z.string().regex(/^merch_[A-Za-z0-9_]+$/),
  mode: z.enum(['test', 'live']),
  returnUrl: z.url({ protocol: /^https$/ }).refine((value) => {
    const url = new URL(value);
    return !url.username && !url.password;
  }),
  taxCode: z.string().regex(/^txcd_[A-Za-z0-9_]+$/),
  termsVersion: boostTermsVersion,
});
const maxAmountMinorUnits = 50_000;
// Peable keeps idempotency keys for 24 hours and requires at least 30 minutes
// of remaining session life at creation.
const sessionWindowSeconds = 23 * 60 * 60;
const minimumCreateWindowSeconds = 35 * 60;

type Receipt = Awaited<ReturnType<BoostCreditClient['consumeCredit']>>;
type ProviderConfig = z.output<typeof configurationSchema>;

function assertFunding(order: Order, context: BoostCheckoutContext, receipt: Receipt) {
  if (
    receipt.checkoutKey !== order.checkoutKey ||
    receipt.billingPeriodId !== context.billingPeriodId ||
    receipt.creditAmountMinorUnits + receipt.checkoutAmountMinorUnits !== order.amountMinor ||
    (receipt.creditAmountMinorUnits > 0 && !receipt.billingPeriodId) ||
    (receipt.state === 'held' &&
      (!receipt.creditAmountMinorUnits || !receipt.checkoutAmountMinorUnits))
  )
    throw new BoostCheckoutError();
  const funding = {
    consumptionId: receipt.consumptionId,
    creditAmountMinorUnits: receipt.creditAmountMinorUnits,
    checkoutAmountMinorUnits: receipt.checkoutAmountMinorUnits,
  };
  if (
    context.funding &&
    (context.funding.consumptionId !== funding.consumptionId ||
      context.funding.creditAmountMinorUnits !== funding.creditAmountMinorUnits ||
      context.funding.checkoutAmountMinorUnits !== funding.checkoutAmountMinorUnits)
  )
    throw new BoostCheckoutError();
  return funding;
}

function binding(order: Order, key: string, intentId = order.id) {
  return {
    intentId,
    operationKey: key,
    accountId: order.contributorOxyUserId,
    postId: order.postId,
    amount: (order.amountMinor ?? 0) / 100,
    currency: 'EUR' as const,
  };
}

function paid(order: Order, key: string, intentId: string, now: Date) {
  return {
    ...binding(order, key, intentId),
    state: 'fulfilled' as const,
    paidAt: now.toISOString(),
    withdrawalDeadline: new Date(now.getTime() + BOOST_WITHDRAWAL_WINDOW_MS).toISOString(),
  };
}

export function createPeableBoostGateway(
  credit: BoostCreditClient,
  openProvider: (payer: string) => Provider,
  settings: () => unknown,
  clock = () => new Date(),
): BoostCheckoutGateway {
  async function save(order: Order, context: BoostCheckoutContext) {
    const updated = await advanceBoostCheckout(order, context);
    if (!updated) throw new BoostCheckoutError();
    return updated;
  }

  async function withProvider<T>(payer: string, use: (client: Provider) => Promise<T>) {
    let client: Provider | undefined;
    try {
      client = openProvider(payer);
      return await use(client);
    } catch (error) {
      // Provider exceptions can include a payer capability or payment details.
      throw error instanceof BoostCheckoutError ? error : new BoostCheckoutError();
    } finally {
      client?.dispose();
    }
  }

  async function lookup(payer: string, key: string) {
    const order = await findBoostCheckout(payer, key);
    if (
      !order?.amountMinor ||
      order.currency !== 'EUR' ||
      order.political !== false ||
      order.immediateStartAcknowledged !== true ||
      !order.consentAt ||
      !order.termsVersion
    )
      throw new BoostCheckoutError('CHECKOUT_NOT_FOUND');
    return order;
  }

  async function prepare(order: Order, configuration: ProviderConfig) {
    if (order.checkoutContext) return order;
    // Verify the live merchant binding before making any change to the grant.
    await withProvider(order.contributorOxyUserId, (client) =>
      assertMerchant(client, configuration.merchantId, configuration.mode === 'live'),
    );
    const grant = await credit.readCredit(order.contributorOxyUserId);
    return save(order, {
      billingPeriodId: grant.billingPeriodId,
      merchantId: configuration.merchantId,
      livemode: configuration.mode === 'live',
      taxCode: configuration.taxCode,
      returnUrl: configuration.returnUrl,
      expiresAt: Math.floor(clock().getTime() / 1000) + sessionWindowSeconds,
    });
  }

  async function reconcile(order: Order, key: string, allowCreate: boolean, sessionHint?: string) {
    const payer = order.contributorOxyUserId;
    if (order.status === 'canceled') return { ...binding(order, key), state: 'closed' as const };
    let context = order.checkoutContext;
    if (!context || !order.amountMinor || order.status !== 'pending_payment')
      throw new BoostCheckoutError();

    const configured = configurationSchema.safeParse(settings());
    const canOpenNewSession =
      allowCreate &&
      configured.success &&
      configured.data.merchantId === context.merchantId &&
      (configured.data.mode === 'live') === context.livemode &&
      configured.data.termsVersion === order.termsVersion;
    if (!context.funding && !canOpenNewSession) throw new BoostCheckoutError();

    // Replaying the same consume call recovers a lost reply and observes the
    // current state of the exact hold, even after the period changes.
    const receipt = await credit
      .consumeCredit(payer, {
        checkoutKey: key,
        billingPeriodId: context.billingPeriodId,
        currency: 'EUR',
        amountMinorUnits: order.amountMinor,
      })
      .catch(async (error: unknown) => {
        // Oxy only returns this before recording the first receipt. Retire the
        // unused key so the payer can review a new order in the current period.
        if (
          context &&
          !context.funding &&
          error instanceof BoostCheckoutError &&
          error.code === 'BOOST_CREDIT_PERIOD_CHANGED'
        )
          await advanceBoostCheckout(order, context, 'canceled');
        throw error;
      });
    const funding = assertFunding(order, context, receipt);
    if (!context.funding) {
      context = { ...context, funding };
      order = await save(order, context);
    }
    if (receipt.state === 'released') return { ...binding(order, key), state: 'closed' as const };
    if (funding.checkoutAmountMinorUnits === 0) {
      if (receipt.state !== 'settled') throw new BoostCheckoutError();
      return paid(order, key, `boost-credit:${funding.consumptionId}`, clock());
    }

    const persistedContext = context;
    return withProvider(payer, async (client) => {
      let current = persistedContext;
      await assertMerchant(client, current.merchantId, current.livemode);
      const canCreate =
        canOpenNewSession &&
        Math.floor(clock().getTime() / 1000) + minimumCreateWindowSeconds < current.expiresAt;
      if (!current.customerId && canCreate) {
        current = { ...current, customerId: await payerCustomer(client, payer, current.livemode) };
        order = await save(order, current);
      }
      const customer = current.customerId;
      if (!customer) return { ...binding(order, key), state: 'pending' as const };

      if (sessionHint && current.sessionId && current.sessionId !== sessionHint)
        throw new BoostCheckoutError();
      let session = sessionHint
        ? await client.checkout.sessions.retrieve(sessionHint)
        : await findPeableSession(client, order, current, customer);
      if (sessionHint && session?.id !== sessionHint) throw new BoostCheckoutError();
      if (!current.sessionId) {
        if (!session && canCreate) {
          session = await createPeableSession(client, order, current, customer, funding);
        }
        if (session) {
          assertSession(order, current, session);
          current = { ...current, sessionId: session.id };
          order = await save(order, current);
          // List and idempotent create responses can omit the embedded secret
          // or predate settlement.
          session = await client.checkout.sessions.retrieve(session.id);
        }
      }
      if (!session) return { ...binding(order, key), state: 'pending' as const };
      assertSession(order, current, session);
      if (session.status === 'complete' && session.payment_status === 'paid') {
        const payment = assertPaid(
          current,
          session,
          await sessionPayment(client, order, current, session),
        );
        if (receipt.state === 'held') {
          const settled = await credit.resolveCredit(payer, { checkoutKey: key, outcome: 'paid' });
          assertFunding(order, current, settled);
          if (settled.state !== 'settled') throw new BoostCheckoutError();
        }
        return paid(order, key, payment.id, clock());
      }
      const payment = await sessionPayment(client, order, current, session);
      const neverPaid =
        session.payment_status === 'unpaid' &&
        (((session.status === 'complete' || session.status === 'expired') &&
          payment?.status === 'canceled') ||
          (session.status === 'expired' && payment === null));
      if (neverPaid) {
        if (receipt.state === 'settled' && funding.creditAmountMinorUnits > 0)
          throw new BoostCheckoutError();
        if (receipt.state === 'held') {
          const released = await credit.resolveCredit(payer, {
            checkoutKey: key,
            outcome: 'never_paid',
          });
          assertFunding(order, current, released);
          if (released.state !== 'released') throw new BoostCheckoutError();
        }
        return { ...binding(order, key), state: 'closed' as const };
      }

      const clientSecret = session.client_secret;
      return {
        ...binding(order, key),
        state: 'pending' as const,
        ...(allowCreate &&
        session.status === 'open' &&
        session.expires_at > Math.floor(clock().getTime() / 1000) &&
        clientSecret?.startsWith(`${session.id}_secret_`)
          ? {
              checkout: {
                clientSecret,
                checkoutAmountMinorUnits: funding.checkoutAmountMinorUnits,
                currency: 'EUR' as const,
                livemode: current.livemode,
              },
            }
          : {}),
      };
    });
  }

  return {
    async readReview(payer) {
      const current = configurationSchema.safeParse(settings());
      if (!current.success) throw new BoostCheckoutError();
      await withProvider(payer, (client) =>
        assertMerchant(client, current.data.merchantId, current.data.mode === 'live'),
      );
      return {
        termsVersion: current.data.termsVersion,
        currency: 'EUR',
        minAmountMinorUnits: Math.round(MtnConfig.promotion.minimumContribution.amount * 100),
        maxAmountMinorUnits,
      };
    },
    async start(payer, input) {
      const configuration = configurationSchema.safeParse(settings());
      if (!configuration.success) throw new BoostCheckoutError();
      const key = input.idempotencyKey;
      const order = await lookup(payer, key);
      if (
        order.postId !== input.postId ||
        order.amountMinor !== input.review.amountMinorUnits ||
        input.amount !== order.amountMinor / 100 ||
        input.review.immediateStart !== true ||
        order.termsVersion !== input.review.termsVersion ||
        configuration.data.termsVersion !== input.review.termsVersion
      )
        throw new BoostCheckoutError('CHECKOUT_REVIEW_CHANGED');
      return reconcile(await prepare(order, configuration.data), key, true);
    },
    async read(payer, key, sessionId) {
      const order = await lookup(payer, key);
      return reconcile(order, key, false, sessionId);
    },
    async withdraw(payer, input, refundId) {
      const order = await lookup(payer, input.operationKey);
      const context = order.checkoutContext;
      const funding = context?.funding;
      const total = order.amountMinor;
      if (
        !context ||
        !funding ||
        !total ||
        order.status !== 'paid' ||
        !Number.isSafeInteger(input.undeliveredAmountMicros) ||
        input.undeliveredAmountMicros <= 0 ||
        input.undeliveredAmountMicros > total * 10_000
      )
        throw new BoostCheckoutError('WITHDRAWAL_UNAVAILABLE');
      const refundAmountMinorUnits = boostRefundAmount(
        funding.checkoutAmountMinorUnits,
        total,
        input.undeliveredAmountMicros,
      );
      const result = { ...input, currency: 'EUR' as const, refundAmountMinorUnits };
      if (!refundAmountMinorUnits) return { ...result, state: 'refunded' };
      const sessionId = context.sessionId;
      if (!sessionId) throw new BoostCheckoutError();
      return withProvider(payer, async (client) => {
        await assertMerchant(client, context.merchantId, context.livemode);
        const session = await client.checkout.sessions.retrieve(sessionId);
        assertSession(order, context, session);
        const payment = assertPaid(
          context,
          session,
          await sessionPayment(client, order, context, session),
        );
        if (payment.id !== order.paymentRef) throw new BoostCheckoutError();
        if (payment.rail !== 'card') return { ...result, state: 'manual_review' as const };
        const key = `mention-boost-withdrawal:${input.withdrawalId}`;
        const refund = refundId
          ? await client.refunds.retrieve(refundId)
          : await client.refunds.create(
              {
                payment_intent: payment.id,
                external_ref: key,
                amount: String(refundAmountMinorUnits),
                reason: 'requested_by_customer',
              },
              { idempotencyKey: key },
            );
        if (
          (refundId && refund.id !== refundId) ||
          refund.external_ref !== key ||
          refund.livemode !== context.livemode ||
          reference(refund.payment_intent) !== payment.id ||
          refund.currency !== 'EUR' ||
          refund.amount !== String(refundAmountMinorUnits)
        )
          throw new BoostCheckoutError();
        return {
          ...result,
          state:
            refund.status === 'succeeded'
              ? 'refunded'
              : refund.status === 'pending'
                ? 'pending'
                : 'manual_review',
        };
      });
    },
  };
}

export const peableBoostCheckoutGateway = createPeableBoostGateway(
  oxyBoostCreditClient,
  (accountId) => peableForOxyService({ oxy: getServiceOxyClient(), actingFor: { accountId } }),
  () => (config.boostPayments.webhookSecret ? config.boostPayments : undefined),
);
