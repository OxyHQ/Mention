/** Where Peable's tip events arrive, and which of them Mention subscribes the endpoint to. Dependency-free, so the
 * provisioning job and the route share it without loading the service graph. */
export const TIPS_WEBHOOK_PATH = '/webhooks/peable/tips';

export const TIPS_WEBHOOK_EVENTS = [
  'connected_account.updated',
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
] as const;
