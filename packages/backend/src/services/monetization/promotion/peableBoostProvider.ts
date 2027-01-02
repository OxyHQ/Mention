import type { CheckoutSession, Peable } from '@peable.to/sdk';
import type { findBoostCheckout } from '../../../db/promotions/potRepository';
import {
  BoostCheckoutError,
  type BoostCheckoutContext,
  type BoostFunding,
} from './checkoutGateway';

export type BoostCheckoutOrder = NonNullable<Awaited<ReturnType<typeof findBoostCheckout>>>;
export type PeableBoostProvider = Pick<Peable, 'products' | 'checkout' | 'refunds' | 'dispose'>;
type Order = BoostCheckoutOrder;
type Provider = PeableBoostProvider;

export function reference(value: string | { id: string } | null): string | null {
  return typeof value === 'string' ? value : (value?.id ?? null);
}

export function checkoutReference(order: Order) {
  return `mention-boost:${order.checkoutKey}`;
}

/**
 * Mention sells on the Oxy merchant inside its own app scope (Peable ADR 0027
 * D2), where another scope's product is an unknown one. Reading the Boost
 * product therefore proves the scope, the environment and the tax code.
 */
export async function assertBoostProduct(
  client: Provider,
  expected: { productId: string; taxCode: string; livemode: boolean },
) {
  const product = await client.products.retrieve(expected.productId);
  if (
    product.id !== expected.productId ||
    !product.active ||
    product.livemode !== expected.livemode ||
    product.tax_code !== expected.taxCode
  )
    throw new BoostCheckoutError();
}

/** The session with its payment: an app scope reads a payment only through its session. */
export function retrieveSession(client: Provider, id: string) {
  return client.checkout.sessions.retrieve(id, { expand: ['payment_intent'] });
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
    session.connected_account !== null ||
    session.currency !== 'EUR' ||
    session.amount_subtotal !== amount ||
    session.amount_total !== amount ||
    session.expires_at !== context.expiresAt ||
    session.automatic_tax.enabled !== true
  )
    throw new BoostCheckoutError();
}

export function sessionPayment(
  order: Order,
  context: BoostCheckoutContext,
  session: CheckoutSession,
) {
  const payment = session.payment_intent;
  if (payment === null) return null;
  if (
    typeof payment === 'string' ||
    payment.metadata.mention_boost_key !== order.checkoutKey ||
    payment.metadata.mention_post_id !== order.postId ||
    payment.merchant_id !== context.merchantId ||
    payment.livemode !== context.livemode ||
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
  payment: ReturnType<typeof sessionPayment>,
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

/**
 * Open the order's session. The context is frozen before the first call, so a
 * create whose answer was lost is recovered by repeating it: Peable answers the
 * same idempotency key with the same session.
 */
export function createPeableSession(
  client: Provider,
  order: Order,
  context: BoostCheckoutContext,
  funding: BoostFunding,
) {
  const checkoutKey = order.checkoutKey;
  if (!checkoutKey) throw new BoostCheckoutError();
  return client.checkout.sessions.create(
    {
      mode: 'payment',
      ui_mode: 'embedded',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'EUR',
            unit_amount: String(funding.checkoutAmountMinorUnits),
            tax_behavior: 'inclusive',
            product: context.productId,
          },
        },
      ],
      automatic_tax: { enabled: true },
      billing_address_collection: 'required',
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
