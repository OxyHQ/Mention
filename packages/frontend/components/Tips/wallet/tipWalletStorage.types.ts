/**
 * What this device keeps about the viewer's tip wallet. Secret material (the phrase) lives only in the platform's
 * secure storage, scoped to the signed-in account, and is never sent, logged or put in analytics.
 *
 * - `identity`: the account already has an Oxy identity key, which is its wallet. Nothing is created or kept, only
 *   remembered, so the app does not ask again.
 * - `pending`: a wallet this device generated and stored BEFORE asking Peable to register it, so a crash or a
 *   failed request retries with the same wallet instead of making another.
 * - `registered`: Peable knows its public key; the phrase is the only way to spend what it receives.
 */
export type TipWalletRecord =
  | { status: 'identity' }
  | { status: 'pending' | 'registered'; phrase: string; publicKey: string };

export interface TipWalletStorage {
  read(userId: string): Promise<TipWalletRecord | null>;
  write(userId: string, record: TipWalletRecord): Promise<void>;
  remove(userId: string): Promise<void>;
}

/** The storage this platform has cannot hold a secret safely, so no wallet is made here. */
export class TipWalletStorageUnavailableError extends Error {
  constructor() {
    super('secure storage is not available');
    this.name = 'TipWalletStorageUnavailableError';
  }
}

export function parseTipWalletRecord(raw: string | null): TipWalletRecord | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<TipWalletRecord> & Record<string, unknown>;
    if (value.status === 'identity') return { status: 'identity' };
    if (
      (value.status === 'pending' || value.status === 'registered') &&
      typeof value.phrase === 'string' &&
      typeof value.publicKey === 'string'
    ) {
      return { status: value.status, phrase: value.phrase, publicKey: value.publicKey };
    }
  } catch {
    // An unreadable record is no record: never guess a wallet from it.
  }
  return null;
}
