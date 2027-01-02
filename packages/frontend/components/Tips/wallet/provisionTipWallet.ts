/**
 * Makes the creator's tip wallet on the creator's own device, with nothing to set up (docs/tips.md).
 *
 * The next time a signed-in native account that takes tips opens Mention and has no Peable wallet, THIS device
 * generates one: a BIP39 phrase from the platform's secure random source, stored in the device's secure storage
 * BEFORE anything is sent, then only its PUBLIC key and a signature proving possession are registered with Peable
 * for the signed-in account. No phrase, seed or private key is ever sent, logged or stored on a server.
 *
 * Rules it keeps, each pinned in its test:
 * - an account that already has an Oxy identity key keeps it: nothing is created and no sign-in method is touched;
 * - a wallet already registered is never replaced; when another device registered one, this device adopts THAT
 *   wallet (it discards only a pending key it never registered, which holds no funds) and offers to restore it;
 * - a wallet generated here is persisted first, so a failed request or a crash retries with the SAME wallet;
 * - two tabs or devices racing are settled by Peable's write-once answer, and one device at a time by a lock.
 */
import type { RegisterTipWalletRequest, TipSettings } from '@mention/shared-types/tips';
import type { TipWalletKey } from './tipWalletKey';
import type { TipWalletStorage } from './tipWalletStorage.types';

export type RegisterOutcome =
  | { kind: 'registered' }
  /** Another device's wallet is the wallet: its public key, when Peable named it. */
  | { kind: 'exists'; registeredWalletKey: string | null }
  | { kind: 'identity' }
  | { kind: 'failed' };

export interface ProvisionDeps {
  storage: TipWalletStorage;
  createPhrase: () => string;
  keyFromPhrase: (phrase: string) => TipWalletKey | null;
  proof: (key: TipWalletKey, userId: string) => string | Promise<string>;
  register: (request: RegisterTipWalletRequest) => Promise<RegisterOutcome>;
}

export type ProvisionOutcome =
  /** The account's own Oxy identity key is its wallet. Nothing made. */
  | 'identity'
  /** This device holds the wallet Peable has registered. */
  | 'ready'
  /** This device just made and registered it. */
  | 'registered'
  /** A wallet is registered, but this device does not hold it: restore it from its phrase. */
  | 'needs-restore'
  /** Not now: tips are off, the wallet could not be read, or there is nowhere safe to keep a secret. */
  | 'skipped'
  /** The wallet is kept on this device and registration will be retried. */
  | 'retry';

export async function provisionTipWallet(
  userId: string,
  settings: Pick<
    TipSettings,
    'acceptTips' | 'wallet' | 'walletSource' | 'registeredWalletKey' | 'registeredWalletKeyKnown'
  >,
  deps: ProvisionDeps,
): Promise<ProvisionOutcome> {
  const { storage } = deps;
  if (settings.wallet === 'unknown') return 'skipped';

  const stored = await storage.read(userId);

  if (settings.wallet === 'ready') {
    return await settleOnReady(userId, settings, stored, storage);
  }

  // No wallet yet: this device makes one, but only for a person who takes tips.
  if (!settings.acceptTips && !(stored && stored.status === 'pending')) return 'skipped';
  const wallet = await ensureLocalWallet(userId, stored, deps);
  if (!wallet) return 'skipped';

  const key = deps.keyFromPhrase(wallet.phrase);
  if (!key || key.publicKey !== wallet.publicKey) return 'skipped';
  const outcome = await deps.register({
    publicKey: key.publicKey,
    proof: await deps.proof(key, userId),
  });
  key.privateKey.fill(0);

  switch (outcome.kind) {
    case 'registered':
      await storage.write(userId, { status: 'registered', ...wallet });
      return 'registered';
    case 'exists':
      if (outcome.registeredWalletKey === wallet.publicKey) {
        await storage.write(userId, { status: 'registered', ...wallet });
        return 'ready';
      }
      if (outcome.registeredWalletKey !== null) {
        // Peable POSITIVELY named a different registered key: another device's wallet is the wallet, and ours was
        // never registered, so it holds nothing.
        await storage.remove(userId);
        return 'needs-restore';
      }
      // Peable said a wallet exists but did not name it (the read failed). It may be ours, whose registration
      // succeeded earlier and whose answer was lost: keep it, and settle on the next visit.
      return 'retry';
    case 'identity':
      // Peable refuses a new registration once the account has an identity key, and it refuses BEFORE looking at
      // whether this very key was registered earlier. So this says nothing about our wallet: keep it, and the next
      // visit reads the registered key and settles.
      return 'retry';
    case 'failed':
      return 'retry';
  }
}

/**
 * Peable says the account has a wallet (its own identity key, or a registered one, or both: the account may have
 * registered a wallet and linked an identity key since). What this device keeps is decided by the registered key
 * Peable NAMES, never by its absence:
 *
 * - the key is this device's (pending or registered): it is registered; mark it so, whatever the account's wallet is now;
 * - the key could not be read: nothing is decided, the local wallet is kept and asked about again;
 * - Peable names a DIFFERENT key: a pending wallet here never registered and holds nothing, so it is dropped (a
 *   registered one is kept whatever happens);
 * - Peable says nothing is registered: a pending wallet is kept as it is (it is never deleted on an absence).
 */
async function settleOnReady(
  userId: string,
  settings: Pick<TipSettings, 'walletSource' | 'registeredWalletKey' | 'registeredWalletKeyKnown'>,
  stored: Awaited<ReturnType<TipWalletStorage['read']>>,
  storage: TipWalletStorage,
): Promise<ProvisionOutcome> {
  const onIdentity = settings.walletSource === 'identity';
  const held = stored && stored.status !== 'identity' ? stored : null;

  if (held && settings.registeredWalletKeyKnown !== true) return 'retry';

  if (held) {
    const registeredKey = settings.registeredWalletKey;
    if (registeredKey === held.publicKey) {
      if (held.status === 'pending') await storage.write(userId, { ...held, status: 'registered' });
      return onIdentity ? 'identity' : 'ready';
    }
    if (registeredKey !== null && held.status === 'pending') {
      // A different key was positively registered: ours never was.
      await storage.remove(userId);
      return onIdentity ? await rememberIdentity(userId, storage) : 'needs-restore';
    }
    if (held.status === 'pending') return 'retry';
    // A registered wallet here is never touched.
    return onIdentity ? 'identity' : 'ready';
  }

  if (onIdentity) return await rememberIdentity(userId, storage);
  // A registered wallet exists that this device does not hold.
  return 'needs-restore';
}

/** Remember, only where this device holds nothing, that the account's wallet is its identity key. */
async function rememberIdentity(
  userId: string,
  storage: TipWalletStorage,
): Promise<ProvisionOutcome> {
  if ((await storage.read(userId)) === null) await storage.write(userId, { status: 'identity' });
  return 'identity';
}

/** The wallet this device holds, or a new one, persisted before anything is registered. */
async function ensureLocalWallet(
  userId: string,
  stored: Awaited<ReturnType<TipWalletStorage['read']>>,
  deps: ProvisionDeps,
): Promise<{ phrase: string; publicKey: string } | null> {
  if (stored && stored.status !== 'identity') {
    return { phrase: stored.phrase, publicKey: stored.publicKey };
  }
  const phrase = deps.createPhrase();
  const key = deps.keyFromPhrase(phrase);
  if (!key) return null;
  const publicKey = key.publicKey;
  key.privateKey.fill(0);
  await deps.storage.write(userId, { status: 'pending', phrase, publicKey });
  // Read it back: a wallet that cannot be read again must not be registered.
  const kept = await deps.storage.read(userId);
  if (!kept || kept.status === 'identity' || kept.publicKey !== publicKey) return null;
  return { phrase, publicKey };
}

/** One provisioning at a time per account on this device, across tabs where the browser has locks. */
export async function withTipWalletLock<T>(userId: string, run: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (locks) {
    return (await locks.request(`mention-tip-wallet:${userId}`, run)) as T;
  }
  const previous = queues.get(userId) ?? Promise.resolve();
  const next = previous.then(run, run);
  queues.set(
    userId,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}
const queues = new Map<string, Promise<void>>();
