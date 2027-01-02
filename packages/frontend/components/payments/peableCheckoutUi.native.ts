import * as checkoutUi from '@peable.to/sdk/checkout/ui';

export { randomUUID as createCheckoutRequestId } from 'expo-crypto';

export const PeableSheetCheckout = checkoutUi.PeableSheetCheckout;

/** Native builds already contain the checkout module. */
export function loadPeableCheckoutUi(): Promise<typeof checkoutUi> {
  return Promise.resolve(checkoutUi);
}
