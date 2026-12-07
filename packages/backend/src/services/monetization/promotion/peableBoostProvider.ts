import { createHash } from 'node:crypto';
import { MENTION_SERVICE_APPLICATION_ID } from '@oxy.so/mention-contracts';
import type { CheckoutSession, Peable } from '@peable.to/sdk';
import type { findBoostCheckout } from '../../../db/promotions/potRepository';
import {
  BoostCheckoutError,
  type BoostCheckoutContext,
  type BoostFunding,
} from './checkoutGateway';

export type BoostCheckoutOrder = NonNullable<Awaited<ReturnType<typeof findBoostCheckout>>>;
export type PeableBoostProvider = Pick<
  Peable,
  'merchants' | 'customers' | 'checkout' | 'paymentIntents' | 'refunds' | 'dispose'
>;
type Order = BoostCheckoutOrder;
type Provider = PeableBoostProvider;

export function reference(value: string | { id: string } | null): string | null {
  return typeof value === 'string' ? value : (value?.id ?? null);
}

export function checkoutReference(order: Order) {
  return `mention-boost:${order.checkoutKey}`;
}

export async function assertMerchant(client: Provider, merchantId: string, livemode: boolean) {
  const merchant = await client.merchants.retrieve();
  if (
    merchant.id !== merchantId ||
    merchant.oxy_app_id !== MENTION_SERVICE_APPLICATION_ID ||
    merchant.livemode !== livemode
  )
    throw new BoostCheckoutError();
}

export async function payerCustomer(client: Provider, payer: string, livemode: boolean) {
  const payerId = createHash('sha256').update(payer).digest('hex');
  const validate = (customer: {
    id: string;
    livemode: boolean;
    metadata: Record<string, string>;
  }) => {
    if (customer.livemode !== livemode || customer.metadata.mention_boost_payer !== payerId)
      throw new BoostCheckoutError();
    return customer.id;
  };
  const existing = await client.customers.search({
    query: `metadata['mention_boost_payer']:'${payerId}'`,
    limit: 2,
  });
  if (existing.data.length > 1 || existing.has_more) throw new BoostCheckoutError();
  if (existing.data[0]) return validate(existing.data[0]);
  return validate(
    await client.customers.create(
      { metadata: { mention_boost_payer: payerId } },
      { idempotencyKey: `mention-boost-customer:${payerId}` },
    ),
  );
}

export function assertSession(
  order: Order,
  context: BoostCheckoutContext,
  session: CheckoutSession,
) {
  const amount = String(context.funding?.checkoutAmountMinorUnits);
  if (
    !/^cs_[A-Za-z0-9_]+$/.test(session.id) ||
    (context.sessionId && session.id !== context.sessionId) ||
    session.client_reference_id !== checkoutReference(order) ||
    session.metadata.mention_post_id !== order.postId ||
    session.mode !== 'payment' ||
    session.ui_mode !== 'embedded' ||
    session.livemode !== context.livemode ||
    reference(session.customer) !== context.customerId ||
    session.connected_account !== null ||
    session.currency !== 'EUR' ||
    session.amount_subtotal !== amount ||
    session.amount_total !== amount ||
    session.expires_at !== context.expiresAt ||
    session.automatic_tax.enabled !== true
  )
    throw new BoostCheckoutError();
}

export async function sessionPayment(
  client: Provider,
  order: Order,
  context: BoostCheckoutContext,
  session: CheckoutSession,
) {
  const id = reference(session.payment_intent);
  if (!id) return null;
  const payment = await client.paymentIntents.retrieve(id);
  if (
    payment.id !== id ||
    payment.metadata.mention_boost_key !== order.checkoutKey ||
    payment.metadata.mention_post_id !== order.postId ||
    payment.merchant_id !== context.merchantId ||
    payment.livemode !== context.livemode ||
    reference(payment.customer) !== context.customerId ||
    payment.connected_account !== null ||
    payment.on_behalf_of !== null ||
    payment.transfer_data !== null ||
    payment.application_fee_amount !== null
  )
    throw new BoostCheckoutError();
  return payment;
}

export function assertPaid(
  context: BoostCheckoutContext,
  session: CheckoutSession,
  payment: Awaited<ReturnType<typeof sessionPayment>>,
) {
  if (
    session.status !== 'complete' ||
    session.payment_status !== 'paid' ||
    session.automatic_tax.status !== 'complete' ||
    payment?.status !== 'succeeded' ||
    (payment.rail === 'card' &&
      (payment.currency !== 'EUR' ||
        payment.amount_received !== String(context.funding?.checkoutAmountMinorUnits)))
  )
    throw new BoostCheckoutError();
  return payment;
}

/** Recover a create that succeeded before Mention could save its response. */
export async function findPeableSession(
  client: Provider,
  order: Order,
  context: BoostCheckoutContext,
  customer: string,
) {
  if (context.sessionId) return client.checkout.sessions.retrieve(context.sessionId);
  let session: CheckoutSession | undefined;
  for await (const candidate of client.checkout.sessions.list({
    customer,
    created: { gte: Math.floor(order.createdAt.getTime() / 1000) - 60 },
    limit: 100,
  })) {
    if (candidate.client_reference_id !== checkoutReference(order)) continue;
    if (session) throw new BoostCheckoutError();
    session = candidate;
  }
  return session;
}

export function createPeableSession(
  client: Provider,
  order: Order,
  context: BoostCheckoutContext,
  customer: string,
  funding: BoostFunding,
) {
  const checkoutKey = order.checkoutKey;
  if (!checkoutKey) throw new BoostCheckoutError();
  return client.checkout.sessions.create(
    {
      mode: 'payment',
      ui_mode: 'embedded',
      customer,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'EUR',
            unit_amount: String(funding.checkoutAmountMinorUnits),
            tax_behavior: 'inclusive',
            product_data: { name: 'Mention Boost', tax_code: context.taxCode },
          },
        },
      ],
      automatic_tax: { enabled: true },
      client_reference_id: checkoutReference(order),
      metadata: {
        mention_post_id: order.postId,
        oxy_product_id: 'mention_boost',
        oxy_offer_id: 'mention_boost',
      },
      payment_intent_data: {
        metadata: {
          mention_boost_key: checkoutKey,
          mention_post_id: order.postId,
          oxy_product_id: 'mention_boost',
          oxy_offer_id: 'mention_boost',
        },
      },
      success_url: context.returnUrl,
      expires_at: context.expiresAt,
    },
    { idempotencyKey: checkoutKey },
  );
}
