/**
 * The ONE lazy boundary of the on-device tip wallet.
 *
 * Everything that touches the wallet (the FairCoin library, BIP39 and secp256k1, secure storage, provisioning,
 * backup and restore) is reached through `import('./wallet/tipWalletRuntime')` and nothing else. One boundary, not
 * one per caller: the bundler hoists a module that several async chunks share into the chunk every page loads first,
 * so three callers each importing the pieces they need would put the whole wallet in the first screen's JavaScript
 * (measured: +14.6 KB over the first-load budget). Through this single entry it is a separate chunk, fetched the first
 * time a creator's device provisions, backs up or restores a wallet.
 */
export {
  holdsRegisteredTipWallet,
  restoreTipWallet,
  revealRegisteredTipWalletPhrase,
} from './restoreTipWallet';
export { runTipWalletProvisioning } from './runTipWalletProvisioning';

import { tipWalletStorage } from './tipWalletStorage';

/** Whether this device already settled what it needs to know: an identity wallet, or the registered one held here. */
export async function tipWalletSettledOnDevice(userId: string): Promise<boolean> {
  const stored = await tipWalletStorage.read(userId);
  return stored?.status === 'identity' || stored?.status === 'registered';
}
