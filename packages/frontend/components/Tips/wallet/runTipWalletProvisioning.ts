/**
 * The real wiring of {@link provisionTipWallet}: the platform's secure storage, the key code, and Mention's
 * `POST /tips/wallet`. Loaded lazily (`TipWalletProvisioner`, the settings page), so none of it, nor the
 * FairCoin library it brings, is part of the first screen.
 */
import type { TipSettings } from '@mention/shared-types/tips';
import { normalizeApiError } from '@/utils/apiError';
import { tipService } from '@/services/tipService';
import {
  provisionTipWallet,
  withTipWalletLock,
  type ProvisionOutcome,
  type RegisterOutcome,
} from './provisionTipWallet';
import { createTipWalletPhrase, tipWalletKeyFromPhrase, tipWalletProof } from './tipWalletKey';
import { tipWalletStorage } from './tipWalletStorage';
import { TipWalletStorageUnavailableError } from './tipWalletStorage.types';

async function register(request: { publicKey: string; proof: string }): Promise<RegisterOutcome> {
  try {
    await tipService.registerWallet(request);
    return { kind: 'registered' };
  } catch (error) {
    const { code, status } = normalizeApiError(error);
    if (code === 'wallet-exists') {
      const body = (error as { response?: { data?: { registeredWalletKey?: unknown } } }).response
        ?.data;
      const key = typeof body?.registeredWalletKey === 'string' ? body.registeredWalletKey : null;
      return { kind: 'exists', registeredWalletKey: key };
    }
    if (code === 'wallet-identity') return { kind: 'identity' };
    void status;
    // Anything else leaves the wallet kept on this device, and the next visit registers the same one again.
    return { kind: 'failed' };
  }
}

/** Make this account's tip wallet on this device if it needs one. Never throws. */
export async function runTipWalletProvisioning(
  userId: string,
  settings: TipSettings,
): Promise<ProvisionOutcome> {
  try {
    return await withTipWalletLock(userId, () =>
      provisionTipWallet(userId, settings, {
        storage: tipWalletStorage,
        createPhrase: createTipWalletPhrase,
        keyFromPhrase: tipWalletKeyFromPhrase,
        proof: tipWalletProof,
        register,
      }),
    );
  } catch (error) {
    // No safe storage here, or a platform failure: no wallet is made, nothing is sent, and the next visit asks again.
    if (!(error instanceof TipWalletStorageUnavailableError)) {
      // Deliberately nothing is logged with the error: it could carry a path or a value from secure storage.
    }
    return 'skipped';
  }
}
