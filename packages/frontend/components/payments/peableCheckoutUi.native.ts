import * as checkoutUi from '@peable.to/sdk/checkout/ui';

export const PeableSheetCheckout = checkoutUi.PeableSheetCheckout;

/** Native builds already contain the checkout module. */
export function loadPeableCheckoutUi(): Promise<typeof checkoutUi> {
  return Promise.resolve(checkoutUi);
}
