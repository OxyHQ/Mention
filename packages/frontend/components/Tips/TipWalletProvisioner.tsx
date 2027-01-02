import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { tipService } from '@/services/tipService';

/** Long enough for the first screen and its feed to settle. */
const IDLE_DELAY_MS = 4_000;

/**
 * Mounted once in `AppProviders`. The next time a signed-in native account opens Mention and has no Peable
 * wallet, its OWN device makes one (`wallet/provisionTipWallet`): nothing to set up, nothing to link. It waits
 * for the app to be idle, asks the server once only while this device has no settled answer, and loads the wallet
 * code lazily, so none of it is in the first screen's JavaScript. It renders nothing and never throws.
 */
export function TipWalletProvisioner() {
  const { user, canUsePrivateApi } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?.id;

  useEffect(() => {
    if (!canUsePrivateApi || !userId) return;
    let cancelled = false;
    // Idle: after the first screen has settled, never in its way.
    const timer = setTimeout(async () => {
      try {
        const [{ tipWalletStorage }, { runTipWalletProvisioning }] = await Promise.all([
          import('./wallet/tipWalletStorage'),
          import('./wallet/runTipWalletProvisioning'),
        ]);
        const stored = await tipWalletStorage.read(userId);
        // Settled on this device: an Oxy identity key is the wallet, or this device holds the registered one.
        if (stored?.status === 'identity' || stored?.status === 'registered') return;
        const queryKey = viewerQueryKeys.tipSettings(userId);
        const settings = await queryClient.fetchQuery({
          queryKey,
          queryFn: () => tipService.settings(),
          staleTime: 0,
        });
        if (cancelled) return;
        const outcome = await runTipWalletProvisioning(userId, settings);
        if (outcome === 'registered' || outcome === 'ready') {
          await queryClient.invalidateQueries({ queryKey });
        }
      } catch {
        // Nothing here may break the app; the next visit asks again.
      }
    }, IDLE_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [canUsePrivateApi, userId, queryClient]);

  return null;
}
