/**
 * The in-memory half of analytics consent (`lib/analyticsConsent.ts` owns the
 * stored half). Separate so that what every post row imports — the traffic
 * reporter asks {@link hasAnalyticsConsent} — never pulls in device storage.
 *
 * Off until the stored answer has been read AND says yes: an event raised
 * before the read finishes is simply not sent.
 */

import { create } from 'zustand';

export interface AnalyticsConsentState {
  granted: boolean;
  /** The person has chosen either way (a stored answer exists). */
  decided: boolean;
  /** The stored answer has been read. */
  loaded: boolean;
}

export const INITIAL_ANALYTICS_CONSENT: AnalyticsConsentState = {
  granted: false,
  decided: false,
  loaded: false,
};

export const useAnalyticsConsentStore = create<AnalyticsConsentState>(() => ({
  ...INITIAL_ANALYTICS_CONSENT,
}));

/** Whether this device may send anonymous usage statistics right now. */
export function hasAnalyticsConsent(): boolean {
  return useAnalyticsConsentStore.getState().granted;
}
