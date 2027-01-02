import { lazy, Suspense } from 'react';
import { useAuth } from '@oxy.so/services/ui/client';
import { useTipCheckoutStore } from '@/stores/tipCheckoutStore';

// Peable's sheet is only paid for when a tip is actually being paid.
const TipPaymentSheet = lazy(() =>
  import('./TipPaymentSheet').then((module) => ({ default: module.TipPaymentSheet })),
);

/**
 * Mounted once in `AppProviders`: pays the open tip in Peable's sheet. Renders nothing until a tip is started,
 * and never for an account other than the one that started it.
 */
export function TipCheckoutHost() {
  const active = useTipCheckoutStore((state) => state.active);
  const close = useTipCheckoutStore((state) => state.close);
  const { user } = useAuth();
  if (!active || active.viewerId !== user?.id) return null;
  return (
    <Suspense fallback={null}>
      <TipPaymentSheet key={active.tipId} checkout={active} onClose={() => close(active.tipId)} />
    </Suspense>
  );
}
