/**
 * Consent to share anonymous usage statistics, per DEVICE (OxyHQ/Mention#2078).
 *
 * OFF until the person turns it on (opt-in), stored locally so it works signed
 * out and never follows an account to another device. Every analytics reporter
 * asks `hasAnalyticsConsent()` (`lib/analyticsConsentState.ts`) before it sends
 * anything; with consent off, nothing is sent at all — not a "no consent"
 * event, nothing. The stored answer is read at app start
 * (`AppInitializer.initializeApp`) and by the Settings → Privacy switch.
 *
 * The first reporter is the anonymous traffic counters
 * (`lib/trafficReporter.ts`, #2371); product analytics and crash reporting
 * (#2078) are meant to reuse this same switch.
 *
 * {@link analyticsConsentDecided} is the hook for a FUTURE consent prompt: it is
 * false until the person has chosen either way. Nothing asks today; a prompt
 * added later shows only while it is false and records the answer through
 * {@link setAnalyticsConsent}.
 */

import { useEffect } from 'react';
import { logger } from '@oxy.so/core/logger';
import { Storage } from '@/utils/storage';
import { INITIAL_ANALYTICS_CONSENT, useAnalyticsConsentStore } from '@/lib/analyticsConsentState';

export { hasAnalyticsConsent, useAnalyticsConsentStore } from '@/lib/analyticsConsentState';

/** Device-scoped on purpose: no viewer id in the key. */
export const ANALYTICS_CONSENT_STORAGE_KEY = 'pref:device:analyticsConsent:v1';

interface StoredConsent {
  granted: boolean;
  decidedAt: string;
}

let loading: Promise<void> | null = null;

/** Read the stored answer once; later calls reuse the first read. Never throws. */
export function loadAnalyticsConsent(): Promise<void> {
  loading ??= (async () => {
    try {
      const stored = await Storage.get<StoredConsent>(ANALYTICS_CONSENT_STORAGE_KEY);
      // A choice made while the read was pending wins over what the read found.
      if (useAnalyticsConsentStore.getState().loaded) return;
      useAnalyticsConsentStore.setState({
        granted: stored?.granted === true,
        decided: typeof stored?.granted === 'boolean',
        loaded: true,
      });
    } catch (error) {
      logger.warn('[analyticsConsent] Failed to read consent; treating it as off', { error });
      if (!useAnalyticsConsentStore.getState().loaded) {
        useAnalyticsConsentStore.setState({ loaded: true });
      }
    }
  })();
  return loading;
}

/** Whether the person has answered (for a future prompt; see the module doc). */
export async function analyticsConsentDecided(): Promise<boolean> {
  await loadAnalyticsConsent();
  return useAnalyticsConsentStore.getState().decided;
}

/** Record the person's choice on this device. Takes effect immediately. */
export async function setAnalyticsConsent(granted: boolean): Promise<void> {
  useAnalyticsConsentStore.setState({ granted, decided: true, loaded: true });
  const stored: StoredConsent = { granted, decidedAt: new Date().toISOString() };
  await Storage.set(ANALYTICS_CONSENT_STORAGE_KEY, stored);
}

/** The switch's state for Settings → Privacy. */
export function useAnalyticsConsent(): {
  granted: boolean;
  loaded: boolean;
  setGranted: (granted: boolean) => Promise<void>;
} {
  const granted = useAnalyticsConsentStore((state) => state.granted);
  const loaded = useAnalyticsConsentStore((state) => state.loaded);
  useEffect(() => {
    void loadAnalyticsConsent();
  }, []);
  return { granted, loaded, setGranted: setAnalyticsConsent };
}

/** Test seam: forget the stored read so the next call reads storage again. */
export function resetAnalyticsConsentForTests(): void {
  loading = null;
  useAnalyticsConsentStore.setState({ ...INITIAL_ANALYTICS_CONSENT });
}
