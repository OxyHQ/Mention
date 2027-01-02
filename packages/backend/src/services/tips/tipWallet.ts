/**
 * Whether a creator has a Peable wallet yet: the hint that decides who is shown a Tip action.
 *
 * A Peable wallet is either the account's own Oxy identity key, or, for an account that signs in by email, a
 * dedicated key its owner generated on their own device and registered (the PUBLIC half only) with Peable. Mention
 * asks PEABLE, the authority that pays them, through its public `faircoin_wallet` state (cached here for a short
 * while): it keeps no copy of Peable's wallet rules and never holds a key. Peable decides again before any order
 * is opened (`faircoin_wallet_missing`), so this is only ever a hint; an account Peable could not be asked about is
 * "unknown" and shows no Tip action, without failing whatever asked.
 *
 * Neither Mention nor Oxy nor Peable creates a wallet: the creator's own device does, in the client.
 */
import { LocalTtlCache } from '../../utils/localTtlCache';
import { logger } from '../../utils/logger';
import { peableTipGateway, type FaircoinWalletRead } from './peableTipGateway';

export type WalletState = 'ready' | 'missing' | 'unknown';
export type WalletSource = 'identity' | 'registered';

export interface WalletAnswer {
  readonly state: WalletState;
  readonly source: WalletSource | null;
}

/** A wallet, once made, stays: a longer answer. A missing one is asked again soon: its owner may be making it. */
export const WALLET_READY_TTL_MS = 5 * 60_000;
export const WALLET_MISSING_TTL_MS = 30_000;

export type WalletReader = (oxyUserId: string) => Promise<FaircoinWalletRead>;

const newCache = () =>
  new LocalTtlCache<WalletAnswer>({ ttlMs: WALLET_READY_TTL_MS, maxEntries: 20_000 });
let cache = newCache();

export function resetTipWalletCache(): void {
  cache = newCache();
}

export function forgetTipWallet(oxyUserId: string): void {
  cache.delete(oxyUserId);
}

/** The wallet state of one Oxy account, as Peable says. Never rejects. */
export async function walletOf(
  oxyUserId: string,
  read: WalletReader = (id) => peableTipGateway.walletOf(id),
  { fresh = false }: { fresh?: boolean } = {},
): Promise<WalletAnswer> {
  if (fresh) cache.delete(oxyUserId);
  const known = cache.get(oxyUserId);
  if (known) return known;
  try {
    const wallet = await read(oxyUserId);
    const answer: WalletAnswer =
      wallet.status === 'ready'
        ? { state: 'ready', source: wallet.source }
        : { state: 'missing', source: null };
    cache.set(
      oxyUserId,
      answer,
      answer.state === 'ready' ? WALLET_READY_TTL_MS : WALLET_MISSING_TTL_MS,
    );
    return answer;
  } catch (error) {
    logger.warn('[Tips] A creator’s wallet could not be read', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return { state: 'unknown', source: null };
  }
}

export async function walletStateOf(
  oxyUserId: string,
  read?: WalletReader,
  options?: { fresh?: boolean },
): Promise<WalletState> {
  return (await walletOf(oxyUserId, read, options)).state;
}
