import { createTipWalletPhrase, tipWalletKeyFromPhrase } from '../tipWalletKey';

let mockRecord: unknown = null;
jest.mock('../tipWalletStorage', () => ({
  tipWalletStorage: {
    read: jest.fn(async () => mockRecord),
    write: jest.fn(async (_u: string, r: unknown) => {
      mockRecord = r;
    }),
    remove: jest.fn(async () => {
      mockRecord = null;
    }),
  },
}));

import {
  holdsRegisteredTipWallet,
  readTipWalletHolding,
  restoreTipWallet,
  revealRegisteredTipWalletPhrase,
} from '../restoreTipWallet';
import { parseTipWalletRecord } from '../tipWalletStorage.types';

beforeEach(() => {
  mockRecord = null;
});

describe('restoring the tip wallet from its recovery phrase', () => {
  it('restores only the wallet Peable has registered for the account, checking its public key', async () => {
    const phrase = createTipWalletPhrase();
    const registered = tipWalletKeyFromPhrase(phrase)?.publicKey ?? '';
    expect(await restoreTipWallet('u', phrase, registered)).toBe('restored');
    expect(mockRecord).toEqual({ status: 'registered', phrase, publicKey: registered });
    expect(await readTipWalletHolding('u', registered)).toEqual({ holds: true, phrase: null });
    // The phrase is given out only when asked for.
    expect((await readTipWalletHolding('u', registered, { reveal: true })).phrase).toBe(phrase);
  });

  it('refuses a phrase of another wallet or no wallet, and stores nothing', async () => {
    const registered = tipWalletKeyFromPhrase(createTipWalletPhrase())?.publicKey ?? '';
    expect(await restoreTipWallet('u', createTipWalletPhrase(), registered)).toBe('mismatch');
    expect(await restoreTipWallet('u', 'not a phrase', registered)).toBe('invalid');
    expect(mockRecord).toBeNull();
  });

  it('does not say this device holds a wallet it holds a different one of', async () => {
    mockRecord = { status: 'registered', phrase: 'x', publicKey: 'aa' };
    expect(await readTipWalletHolding('u', 'bb', { reveal: true })).toEqual({
      holds: false,
      phrase: null,
    });
  });
});

describe('a registered wallet stays reachable', () => {
  it('is backed up and revealed from this device whatever the account’s wallet is now, and only when registered', async () => {
    mockRecord = { status: 'registered', phrase: 'my phrase', publicKey: 'aa' };
    expect(await holdsRegisteredTipWallet('u')).toBe(true);
    expect(await revealRegisteredTipWalletPhrase('u')).toBe('my phrase');
    mockRecord = { status: 'pending', phrase: 'never registered', publicKey: 'aa' };
    expect(await holdsRegisteredTipWallet('u')).toBe(false);
    expect(await revealRegisteredTipWalletPhrase('u')).toBeNull();
    mockRecord = { status: 'identity' };
    expect(await holdsRegisteredTipWallet('u')).toBe(false);
  });
});

describe('the stored record', () => {
  it('reads back only what it wrote, and nothing from a damaged record', () => {
    expect(parseTipWalletRecord(JSON.stringify({ status: 'identity' }))).toEqual({
      status: 'identity',
    });
    expect(
      parseTipWalletRecord(
        JSON.stringify({ status: 'pending', phrase: 'a', publicKey: 'b', extra: 1 }),
      ),
    ).toEqual({ status: 'pending', phrase: 'a', publicKey: 'b' });
    expect(parseTipWalletRecord('{')).toBeNull();
    expect(parseTipWalletRecord(JSON.stringify({ status: 'registered' }))).toBeNull();
    expect(parseTipWalletRecord(null)).toBeNull();
  });
});
