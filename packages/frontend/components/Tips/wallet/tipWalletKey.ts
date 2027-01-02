/**
 * The dedicated tip wallet's key, made and used ONLY on the creator's own device.
 *
 * This module is loaded lazily (`provisionTipWallet`, the settings page): it pulls in the FairCoin protocol
 * library, which nothing on the first screen needs. Nothing here touches the network, a log or analytics.
 *
 * The wallet is a standard BIP39 phrase (`@fairco.in/core`, the library Peable's own wallet is built on). Its
 * receive key is the private key of `TIP_WALLET_DERIVATION_PATH` on that phrase's seed, a branch no ordinary
 * BIP44 wallet uses, so restoring the phrase in another wallet never confuses the two. Peable pays to addresses
 * derived from the PUBLIC key of that node (`deriveSocialReceiveAddress`), and the holder spends with
 * `deriveSocialReceiveSpendingKey(privateKey, index)` from the same library. Only the public key and a
 * signature (proof that this device holds the private key) ever leave the device.
 */
import {
  deriveKeyFromSeed,
  generateMnemonic,
  getNetwork,
  mnemonicToSeed,
  validateMnemonic,
} from '@fairco.in/core';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/curves/utils.js';
import { TIP_WALLET_DERIVATION_PATH, tipWalletProofMessage } from '@mention/shared-types/tips';

export interface TipWalletKey {
  /** Compressed secp256k1 public key, lowercase hex. Safe to send. */
  publicKey: string;
  /** Never leaves the device. Held only for as long as one signature takes. */
  privateKey: Uint8Array;
}

/** A fresh phrase from the platform's secure random source. */
export function createTipWalletPhrase(): string {
  return generateMnemonic();
}

/** The phrase in its canonical form: lowercase words, single spaces. */
export function normalizePhrase(phrase: string): string {
  return phrase.trim().toLowerCase().split(/\s+/).join(' ');
}

/** The receive key a phrase makes, or `null` when it is not a valid phrase. Deterministic. */
export function tipWalletKeyFromPhrase(phrase: string): TipWalletKey | null {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized)) return null;
  const node = getDerivationNode(normalized);
  const privateKey = node.privateKey;
  if (!privateKey) return null;
  return {
    privateKey,
    publicKey: bytesToHex(secp256k1.getPublicKey(privateKey, true)),
  };
}

function getDerivationNode(phrase: string) {
  // The network only picks the extended-key prefix, which no one reads here.
  return deriveKeyFromSeed(mnemonicToSeed(phrase), getNetwork('mainnet')).derive(
    TIP_WALLET_DERIVATION_PATH,
  );
}

/**
 * Proof of possession for `userId`: a compact ECDSA signature by the key over sha256 of the proof message, which
 * binds the key to THIS account so a key someone merely copied cannot be registered for another.
 */
export function tipWalletProof(key: TipWalletKey, userId: string): string {
  const message = new TextEncoder().encode(tipWalletProofMessage(userId, key.publicKey));
  // `prehash` (the default) signs sha256(message), which is what Peable verifies.
  return bytesToHex(secp256k1.sign(message, key.privateKey));
}
