import { lazy, Suspense } from 'react';
import type { PeableSheetCheckoutProps } from '@peable.to/sdk/checkout/ui';

/**
 * One async entry for Boost and Plus. Metro promotes a synchronous dependency
 * shared by separate route chunks into the JavaScript every page downloads.
 */
export function loadPeableCheckoutUi(): Promise<typeof import('@peable.to/sdk/checkout/ui')> {
  return import('@peable.to/sdk/checkout/ui');
}

export function createCheckoutRequestId(): string {
  return globalThis.crypto.randomUUID();
}

const CheckoutSheet = lazy(async () => ({
  default: (await loadPeableCheckoutUi()).PeableSheetCheckout,
}));

export function PeableSheetCheckout(props: PeableSheetCheckoutProps) {
  return (
    <Suspense fallback={null}>
      <CheckoutSheet {...props} />
    </Suspense>
  );
}
