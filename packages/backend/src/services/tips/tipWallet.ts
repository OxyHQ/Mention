/**
 * Whether a creator has a Peable wallet yet: the hint that decides who is shown a Tip action.
 *
 * A Peable wallet is the account's own Oxy identity key, generated on the person's devices and published in their
 * DID document as `#key-1` (Peable ADR 0002, 0021 D5). Mention reads that public document (cached by the Oxy
 * client, and here for a short while), never Peable per post, and never a key of its own. Peable decides again
 * before any order is opened (`faircoin_wallet_missing`), so this is only ever a hint; an account Oxy could not
 * be asked about is "unknown" and shows no Tip action, without failing whatever asked.
 *
 * Mention and Oxy cannot create this wallet for anyone: the private key lives only on the holder's devices, and
 * an account signed in by email has none until its owner creates their Oxy ID themselves (docs/tips.md).
 */
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { LocalTtlCache } from '../../utils/localTtlCache';
import { logger } from '../../utils/logger';

export type WalletState = 'ready' | 'missing' | 'unknown';

/** The verification method type and fragment Peable derives receive addresses from (`resolveIdentityPublicKey`). */
const SECP256K1_VERIFICATION_METHOD_TYPE = 'EcdsaSecp256k1VerificationKey2019';
const ACCOUNT_KEY_FRAGMENT = '#key-1';

/** A wallet, once published, stays: a long answer. A missing one is asked again soon, as the owner may be creating it. */
export const WALLET_READY_TTL_MS = 5 * 60_000;
export const WALLET_MISSING_TTL_MS = 30_000;

export type DidReader = (
  oxyUserId: string,
  options: { fresh: boolean },
) => Promise<{
  verificationMethod?: ReadonlyArray<{ id: string; type: string; publicKeyHex?: string }>;
}>;

const readDid: DidReader = (oxyUserId, { fresh }) =>
  getServiceOxyClient().identity.resolveDid(oxyUserId, { fresh });

const newCache = () =>
  new LocalTtlCache<WalletState>({ ttlMs: WALLET_READY_TTL_MS, maxEntries: 20_000 });
let cache = newCache();

export function resetTipWalletCache(): void {
  cache = newCache();
}

export function forgetTipWallet(oxyUserId: string): void {
  cache.delete(oxyUserId);
}

/** The wallet state of one Oxy account. Never rejects. */
export async function walletStateOf(
  oxyUserId: string,
  read: DidReader = readDid,
  { fresh = false }: { fresh?: boolean } = {},
): Promise<WalletState> {
  if (fresh) cache.delete(oxyUserId);
  const known = cache.get(oxyUserId);
  if (known) return known;
  try {
    const document = await read(oxyUserId, { fresh });
    const ready = (document.verificationMethod ?? []).some(
      (method) =>
        method.type === SECP256K1_VERIFICATION_METHOD_TYPE &&
        typeof method.publicKeyHex === 'string' &&
        method.id.endsWith(ACCOUNT_KEY_FRAGMENT),
    );
    cache.set(
      oxyUserId,
      ready ? 'ready' : 'missing',
      ready ? WALLET_READY_TTL_MS : WALLET_MISSING_TTL_MS,
    );
    return ready ? 'ready' : 'missing';
  } catch (error) {
    logger.warn('[Tips] A creator’s wallet could not be read', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return 'unknown';
  }
}
