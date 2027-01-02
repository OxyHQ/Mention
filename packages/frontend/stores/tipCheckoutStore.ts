import type { SheetCheckoutSource } from '@peable.to/sdk/checkout/ui';
import { create } from 'zustand';

/** A tip whose Peable checkout is open for the person who started it. */
export interface ActiveTipCheckout {
  tipId: string;
  /** The payer's capability over the checkout (carries `cs_…_secret_…`). Never logged, never persisted. */
  source: SheetCheckoutSource;
  amountFairBaseUnits: number;
  /** The signed-in account that started it: another account never sees this checkout. */
  viewerId: string;
}

interface TipCheckoutState {
  active: ActiveTipCheckout | null;
  open(checkout: ActiveTipCheckout): void;
  close(tipId?: string): void;
}

/**
 * The one open tip checkout. The amount sheet starts a tip and hands it here; `TipCheckoutHost` (mounted once in
 * `AppProviders`) pays it in Peable's sheet. In memory only: a reload drops the capability with the page.
 */
export const useTipCheckoutStore = create<TipCheckoutState>((set) => ({
  active: null,
  open: (checkout) => set({ active: checkout }),
  close: (tipId) =>
    set((state) => (tipId && state.active?.tipId !== tipId ? state : { active: null })),
}));
