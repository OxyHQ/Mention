import { createHash } from 'node:crypto';

// expo-crypto's native digest does not exist in jest: the same sha256, from node.
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digest: async (_algorithm: string, data: Uint8Array) => {
    const out = require('node:crypto').createHash('sha256').update(data).digest();
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  },
}));

import { verify as verifyNoble } from '@noble/secp256k1';
import { tipWalletProofMessage } from '@mention/shared-types/tips';
import {
  createTipWalletPhrase,
  normalizePhrase,
  tipWalletKeyFromPhrase,
  tipWalletProof,
} from '../tipWalletKey';

const hex = (value: string) => Uint8Array.from(Buffer.from(value, 'hex'));

describe('the tip wallet key, made on the device', () => {
  it('makes a fresh standard phrase each time, and the same key from the same phrase', () => {
    const one = createTipWalletPhrase();
    expect(createTipWalletPhrase()).not.toBe(one);
    expect(one.split(' ')).toHaveLength(24);
    const key = tipWalletKeyFromPhrase(one);
    expect(key?.publicKey).toMatch(/^0[23][0-9a-f]{64}$/);
    expect(tipWalletKeyFromPhrase(`  ${one.toUpperCase()}  `)?.publicKey).toBe(key?.publicKey);
    expect(normalizePhrase(' A  b\nC ')).toBe('a b c');
  });

  it('refuses a phrase that is not valid, and reads no key from it', () => {
    expect(tipWalletKeyFromPhrase('not a real recovery phrase at all')).toBeNull();
    expect(tipWalletKeyFromPhrase('')).toBeNull();
  });

  it('keeps a separate branch: the receive key is not the phrase’s ordinary wallet key', () => {
    // A fixed phrase, so a change of derivation (and with it every registered wallet) is a visible break.
    const key = tipWalletKeyFromPhrase(
      'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    );
    // The SAME vector Peable's wallet app pins (`receive-key-wallet.test.ts`): the key Mention registers is the key
    // the Peable app spends from. If either changes, every registered wallet is stranded.
    expect(key?.publicKey).toBe(
      '03a11e45a8f08087d3fce4fe01935447abcf8c8f7555765d9bd133f099a7cb8151',
    );
  });

  it('proves possession in the form Peable verifies: sha256 of the proof message, compact, bound to the account', async () => {
    const key = tipWalletKeyFromPhrase(createTipWalletPhrase());
    if (!key) throw new Error('no key');
    const proof = await tipWalletProof(key, 'user-1');
    expect(proof).toMatch(/^[0-9a-f]{128}$/);
    const digest = createHash('sha256')
      .update(tipWalletProofMessage('user-1', key.publicKey), 'utf8')
      .digest();
    // The very call Peable's `registerReceiveKey` makes (`@noble/secp256k1` verify).
    expect(verifyNoble(hex(proof), digest, hex(key.publicKey))).toBe(true);
    // Bound to THIS account: the same proof does not verify for another.
    const other = createHash('sha256')
      .update(tipWalletProofMessage('user-2', key.publicKey), 'utf8')
      .digest();
    expect(verifyNoble(hex(proof), other, hex(key.publicKey))).toBe(false);
  });
});
