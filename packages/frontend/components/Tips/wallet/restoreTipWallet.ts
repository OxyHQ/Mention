/**
 * Restore the tip wallet on this device from its recovery phrase, and reveal it for a backup.
 *
 * The phrase is checked against the PUBLIC key Peable has registered for the account: a phrase that makes any
 * other key is refused, and nothing is stored, sent or registered by restoring. Lazy: the FairCoin library comes
 * with this module, not with the first screen.
 */
import { tipWalletKeyFromPhrase, normalizePhrase } from './tipWalletKey';
import { tipWalletStorage } from './tipWalletStorage';

export type RestoreOutcome = 'restored' | 'mismatch' | 'invalid';

export async function restoreTipWallet(
  userId: string,
  phrase: string,
  registeredWalletKey: string,
): Promise<RestoreOutcome> {
  const key = tipWalletKeyFromPhrase(phrase);
  if (!key) return 'invalid';
  const matches = key.publicKey === registeredWalletKey;
  key.privateKey.fill(0);
  if (!matches) return 'mismatch';
  await tipWalletStorage.write(userId, {
    status: 'registered',
    phrase: normalizePhrase(phrase),
    publicKey: registeredWalletKey,
  });
  return 'restored';
}

/** What this device holds for the account: whether it has the registered wallet, and (only when asked) its phrase. */
export async function readTipWalletHolding(
  userId: string,
  registeredWalletKey: string | null,
  options: { reveal?: boolean } = {},
): Promise<{ holds: boolean; phrase: string | null }> {
  const stored = await tipWalletStorage.read(userId);
  const held = stored !== null && stored.status !== 'identity' ? stored : null;
  const holds = held !== null && registeredWalletKey !== null && held.publicKey === registeredWalletKey;
  return { holds, phrase: holds && options.reveal && held ? held.phrase : null };
}
