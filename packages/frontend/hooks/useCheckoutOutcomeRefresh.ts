import { useEffect, useRef } from 'react';
import { environment } from '@oxy.so/bloom-data';
import { useOxyEvent } from '@oxy.so/services/ui/client';
import { PRODUCT_ACCESS_CHANGED_EVENT } from '@/lib/payments/productAccessSignal';

/**
 * Re-reads a checkout's authoritative outcome from Oxy, and never on a timer.
 *
 * While `enabled`, `read` runs exactly once when it becomes enabled, once per
 * `product_access_changed` socket signal, and once per return to the
 * foreground. Turning `enabled` off (a terminal outcome) stops all of it. Reads
 * never overlap: a trigger that arrives while one is in flight is that read's.
 */
export function useCheckoutOutcomeRefresh(enabled: boolean, read: () => Promise<unknown>): void {
  const readRef = useRef(read);
  const enabledRef = useRef(enabled);
  const inFlight = useRef(false);
  useEffect(() => {
    readRef.current = read;
    enabledRef.current = enabled;
  });
  const refresh = useRef(() => {
    if (!enabledRef.current || inFlight.current) return;
    inFlight.current = true;
    void readRef
      .current()
      .catch(() => undefined)
      .finally(() => {
        inFlight.current = false;
      });
  });
  useOxyEvent(PRODUCT_ACCESS_CHANGED_EVENT, () => refresh.current());
  useEffect(() => {
    if (!enabled) return;
    refresh.current();
    return environment.subscribe((event) => {
      if (event === 'focus') refresh.current();
    });
  }, [enabled]);
}
