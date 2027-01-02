import type { TipSettings } from '@mention/shared-types/tips';
import {
  provisionTipWallet,
  withTipWalletLock,
  type ProvisionDeps,
  type RegisterOutcome,
} from '../provisionTipWallet';
import type { TipWalletRecord, TipWalletStorage } from '../tipWalletStorage.types';

const USER = 'user-1';
const pub = (phrase: string) =>
  `02${Buffer.from(phrase).toString('hex').padEnd(64, '0').slice(0, 64)}`;

function memoryStorage(initial: TipWalletRecord | null = null) {
  let record: TipWalletRecord | null = initial;
  const storage: TipWalletStorage & { record: () => TipWalletRecord | null } = {
    read: jest.fn(async () => record),
    write: jest.fn(async (_u: string, next: TipWalletRecord) => {
      record = next;
    }),
    remove: jest.fn(async () => {
      record = null;
    }),
    record: () => record,
  };
  return storage;
}

function deps(
  storage: TipWalletStorage,
  register: ProvisionDeps['register'] = async () => ({ kind: 'registered' }),
): ProvisionDeps & { sent: unknown[] } {
  let counter = 0;
  const sent: unknown[] = [];
  return {
    storage,
    createPhrase: () => `phrase-${(counter += 1)}`,
    keyFromPhrase: (phrase) => ({
      publicKey: pub(phrase),
      privateKey: new Uint8Array(32).fill(7),
      sign: () => new Uint8Array(64),
    }),
    proof: (key, userId) => `proof:${userId}:${key.publicKey.slice(0, 8)}`,
    register: async (request) => {
      sent.push(request);
      return register(request);
    },
    sent,
  };
}

const settings = (over: Partial<TipSettings> = {}) => ({
  acceptTips: true,
  wallet: 'missing' as const,
  walletSource: null,
  registeredWalletKey: null,
  registeredWalletKeyKnown: true,
  ...over,
});

describe('provisionTipWallet', () => {
  it('leaves an account with an Oxy identity key alone: nothing made, nothing sent', async () => {
    const storage = memoryStorage();
    const d = deps(storage);
    expect(
      await provisionTipWallet(USER, settings({ wallet: 'ready', walletSource: 'identity' }), d),
    ).toBe('identity');
    expect(d.sent).toHaveLength(0);
    expect(storage.record()).toEqual({ status: 'identity' });
  });

  it('keeps a registered wallet, phrase and all, when the account later gets an Oxy identity key', async () => {
    const mine = { status: 'registered', phrase: 'mine', publicKey: pub('mine') } as const;
    const storage = memoryStorage(mine);
    const d = deps(storage);
    expect(
      await provisionTipWallet(USER, settings({ wallet: 'ready', walletSource: 'identity' }), d),
    ).toBe('identity');
    // Never deleted, never overwritten: what it received stays backed up and restorable.
    expect(storage.record()).toEqual(mine);
    expect(storage.remove).not.toHaveBeenCalled();
    expect(storage.write).not.toHaveBeenCalled();
  });

  it('never deletes a registered wallet when Peable answers identity_wallet_exists either', async () => {
    const mine = { status: 'registered', phrase: 'mine', publicKey: pub('mine') } as const;
    const storage = memoryStorage(mine);
    const d = deps(storage, async () => ({ kind: 'identity' }));
    await provisionTipWallet(USER, settings({ wallet: 'missing' }), d);
    expect(storage.record()).toEqual(mine);
  });

  it('makes a wallet on the device and persists it BEFORE registering, sending only the public key and a proof', async () => {
    const storage = memoryStorage();
    const order: string[] = [];
    (storage.write as jest.Mock).mockImplementation(async (_u: string, r: TipWalletRecord) => {
      order.push(`write:${r.status}`);
    });
    const d = deps(storage, async () => {
      order.push('register');
      return { kind: 'registered' };
    });
    // The fake storage above no longer remembers; re-arm a real one for the read-back.
    let held: TipWalletRecord | null = null;
    (storage.write as jest.Mock).mockImplementation(async (_u: string, r: TipWalletRecord) => {
      order.push(`write:${r.status}`);
      held = r;
    });
    (storage.read as jest.Mock).mockImplementation(async () => held);

    expect(await provisionTipWallet(USER, settings(), d)).toBe('registered');
    expect(order).toEqual(['write:pending', 'register', 'write:registered']);
    // Exactly a public key and a proof go out: no phrase, no seed, no private key.
    expect(d.sent).toEqual([
      { publicKey: pub('phrase-1'), proof: `proof:${USER}:${pub('phrase-1').slice(0, 8)}` },
    ]);
    expect(JSON.stringify(d.sent)).not.toContain('phrase-1');
  });

  it('retries registration with the SAME wallet after a failure, and never makes a second', async () => {
    const storage = memoryStorage();
    let calls = 0;
    const d = deps(storage, async () => {
      calls += 1;
      return calls === 1 ? { kind: 'failed' } : { kind: 'registered' };
    });
    expect(await provisionTipWallet(USER, settings(), d)).toBe('retry');
    const kept = storage.record();
    expect(kept).toMatchObject({ status: 'pending', phrase: 'phrase-1' });
    expect(await provisionTipWallet(USER, settings(), d)).toBe('registered');
    expect(d.sent).toHaveLength(2);
    expect((d.sent[1] as { publicKey: string }).publicKey).toBe(pub('phrase-1'));
    expect(storage.record()).toMatchObject({ status: 'registered', phrase: 'phrase-1' });
  });

  it('does not make a wallet for a person who switched tips off, or when Peable could not be read', async () => {
    const storage = memoryStorage();
    const d = deps(storage);
    expect(await provisionTipWallet(USER, settings({ acceptTips: false }), d)).toBe('skipped');
    expect(await provisionTipWallet(USER, settings({ wallet: 'unknown' }), d)).toBe('skipped');
    expect(d.sent).toHaveLength(0);
    expect(storage.record()).toBeNull();
  });

  it('adopts the wallet another device registered, and drops only its own never-registered one', async () => {
    const storage = memoryStorage();
    const theirs = pub('other-device');
    const d = deps(storage, async () => ({ kind: 'exists', registeredWalletKey: theirs }));
    expect(await provisionTipWallet(USER, settings(), d)).toBe('needs-restore');
    expect(storage.record()).toBeNull();
    // Later, Peable says a wallet is registered that this device never held.
    const d2 = deps(
      memoryStorage({ status: 'pending', phrase: 'phrase-x', publicKey: pub('phrase-x') }),
    );
    expect(
      await provisionTipWallet(
        USER,
        settings({ wallet: 'ready', walletSource: 'registered', registeredWalletKey: theirs }),
        d2,
      ),
    ).toBe('needs-restore');
    expect(d2.storage.remove).toHaveBeenCalledTimes(1);
    expect(d2.sent).toHaveLength(0);
  });

  it('keeps a registered wallet and never replaces it, even if Peable names another key', async () => {
    const mine = { status: 'registered', phrase: 'mine', publicKey: pub('mine') } as const;
    const storage = memoryStorage(mine);
    const d = deps(storage);
    expect(
      await provisionTipWallet(
        USER,
        settings({ wallet: 'ready', walletSource: 'registered', registeredWalletKey: pub('mine') }),
        d,
      ),
    ).toBe('ready');
    expect(storage.record()).toEqual(mine);
    expect(d.sent).toHaveLength(0);
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it('records when its own pending wallet turns out to be the registered one (the answer was lost)', async () => {
    const storage = memoryStorage({ status: 'pending', phrase: 'p', publicKey: pub('p') });
    const d = deps(storage);
    expect(
      await provisionTipWallet(
        USER,
        settings({ wallet: 'ready', walletSource: 'registered', registeredWalletKey: pub('p') }),
        d,
      ),
    ).toBe('ready');
    expect(storage.record()).toMatchObject({ status: 'registered' });
  });

  describe('a pending wallet is deleted only when Peable positively names a DIFFERENT registered key', () => {
    const pending = { status: 'pending', phrase: 'p', publicKey: pub('p') } as const;

    it('marks it registered when the registration succeeded but its answer was lost, and the key cannot be read later', async () => {
      // Registration reached Peable; the app closed before storage said so. Next visit Peable's key read fails.
      const storage = memoryStorage(pending);
      const d = deps(storage);
      expect(
        await provisionTipWallet(
          USER,
          settings({
            wallet: 'ready',
            walletSource: 'registered',
            registeredWalletKey: null,
            registeredWalletKeyKnown: false,
          }),
          d,
        ),
      ).toBe('retry');
      expect(storage.record()).toEqual(pending);
      expect(storage.remove).not.toHaveBeenCalled();
      // And when the key is readable again, it is this device's: registered, kept.
      expect(
        await provisionTipWallet(
          USER,
          settings({ wallet: 'ready', walletSource: 'registered', registeredWalletKey: pub('p') }),
          d,
        ),
      ).toBe('ready');
      expect(storage.record()).toMatchObject({ status: 'registered', phrase: 'p' });
    });

    it('marks it registered, and keeps it, when the account now has an identity key and Peable names this key', async () => {
      const storage = memoryStorage(pending);
      const d = deps(storage);
      expect(
        await provisionTipWallet(
          USER,
          settings({ wallet: 'ready', walletSource: 'identity', registeredWalletKey: pub('p') }),
          d,
        ),
      ).toBe('identity');
      expect(storage.record()).toMatchObject({ status: 'registered', phrase: 'p' });
      expect(storage.remove).not.toHaveBeenCalled();
    });

    it('keeps it when the account has an identity key and the registered key cannot be read', async () => {
      const storage = memoryStorage(pending);
      const d = deps(storage);
      expect(
        await provisionTipWallet(
          USER,
          settings({
            wallet: 'ready',
            walletSource: 'identity',
            registeredWalletKeyKnown: false,
          }),
          d,
        ),
      ).toBe('retry');
      expect(storage.record()).toEqual(pending);
    });

    it('keeps it when Peable says nothing is registered: an absence never deletes a wallet', async () => {
      const storage = memoryStorage(pending);
      const d = deps(storage);
      expect(
        await provisionTipWallet(USER, settings({ wallet: 'ready', walletSource: 'identity' }), d),
      ).toBe('retry');
      expect(storage.record()).toEqual(pending);
      expect(storage.remove).not.toHaveBeenCalled();
    });

    it('drops it only when a DIFFERENT key is registered, and remembers the identity wallet', async () => {
      const storage = memoryStorage(pending);
      const d = deps(storage);
      expect(
        await provisionTipWallet(
          USER,
          settings({
            wallet: 'ready',
            walletSource: 'identity',
            registeredWalletKey: pub('other'),
          }),
          d,
        ),
      ).toBe('identity');
      expect(storage.remove).toHaveBeenCalledTimes(1);
      expect(storage.record()).toEqual({ status: 'identity' });
    });

    it('keeps it when the answer to a registration says a wallet exists but names none', async () => {
      const storage = memoryStorage();
      const d = deps(storage, async () => ({ kind: 'exists', registeredWalletKey: null }));
      expect(await provisionTipWallet(USER, settings(), d)).toBe('retry');
      expect(storage.record()).toMatchObject({ status: 'pending', phrase: 'phrase-1' });
      expect(storage.remove).not.toHaveBeenCalled();
    });

    it('keeps it when Peable refuses the registration because the account now has an identity key', async () => {
      // Peable refuses BEFORE looking at whether this very key was registered earlier, so the refusal says
      // nothing about our wallet.
      const storage = memoryStorage(pending);
      const d = deps(storage, async () => ({ kind: 'identity' }));
      expect(await provisionTipWallet(USER, settings(), d)).toBe('retry');
      expect(storage.record()).toEqual(pending);
      expect(storage.remove).not.toHaveBeenCalled();
    });

    it('never touches a REGISTERED wallet, whatever Peable names or fails to', async () => {
      const mine = { status: 'registered', phrase: 'mine', publicKey: pub('mine') } as const;
      for (const over of [
        { wallet: 'ready', walletSource: 'identity', registeredWalletKey: pub('other') },
        { wallet: 'ready', walletSource: 'registered', registeredWalletKeyKnown: false },
        { wallet: 'ready', walletSource: 'identity' },
      ] as const) {
        const storage = memoryStorage(mine);
        await provisionTipWallet(USER, settings(over), deps(storage));
        expect(storage.record()).toEqual(mine);
      }
    });
  });

  it('does not register a wallet it cannot read back from storage', async () => {
    const storage = memoryStorage();
    (storage.read as jest.Mock).mockResolvedValue(null);
    const d = deps(storage);
    expect(await provisionTipWallet(USER, settings(), d)).toBe('skipped');
    expect(d.sent).toHaveLength(0);
  });
});

describe('withTipWalletLock', () => {
  it('runs one provisioning at a time per account', async () => {
    const log: string[] = [];
    const slow = (name: string, ms: number) =>
      withTipWalletLock('u', async () => {
        log.push(`${name}:start`);
        await new Promise((resolve) => setTimeout(resolve, ms));
        log.push(`${name}:end`);
      });
    await Promise.all([slow('a', 20), slow('b', 1)]);
    expect(log).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
  });
});
