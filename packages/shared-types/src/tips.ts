/**
 * Creator tips in FairCoin (docs/tips.md): the amount rules and the wire shapes the backend and the
 * client share.
 *
 * A tip is paid by the tipper's wallet into the Peable wallet of the creator's own Oxy account, which Peable
 * resolves from their Oxy user id: a creator links nothing. Amounts are FAIR base units (1 FAIR = 10^8), what
 * Peable's `FAIR` currency counts in; nothing is converted.
 */

/** FAIR base units in one FAIR. */
export const FAIR_BASE_UNITS_PER_COIN = 100_000_000;
/** Decimal places of a FAIR. */
export const FAIR_DECIMALS = 8;

/** The smallest tip: 0.01 FAIR. */
export const TIP_MIN_FAIR_BASE_UNITS = 1_000_000;
/** The largest tip: 10,000 FAIR. A safe integer with room to spare. */
export const TIP_MAX_FAIR_BASE_UNITS = 10_000 * FAIR_BASE_UNITS_PER_COIN;
/** The preset amounts the tip sheet offers, in whole FAIR. */
export const TIP_PRESET_FAIR_AMOUNTS = [1, 5, 10, 25] as const;

export type ParsedFairAmount =
  | { ok: true; baseUnits: number }
  | { ok: false; reason: 'empty' | 'format' | 'precision' | 'too_small' | 'too_large' };

/**
 * A typed FAIR amount (`"2.5"`, `"0,25"`) as FAIR base units. Whole digits and at most
 * {@link FAIR_DECIMALS} decimals; no sign, no exponent, no grouping. The sum is built from the digits, never
 * from a float, so `0.1 + 0.2` cannot round a tip. A typed amount outside the tip range is refused with why.
 */
export function parseFairAmount(input: string): ParsedFairAmount {
  const text = input.trim();
  if (text === '') return { ok: false, reason: 'empty' };
  const match = /^(\d{1,9})(?:[.,](\d*))?$/.exec(text);
  if (!match) return { ok: false, reason: /^\d{10,}/.test(text) ? 'too_large' : 'format' };
  const fraction = match[2] ?? '';
  if (fraction.length > FAIR_DECIMALS) return { ok: false, reason: 'precision' };
  const baseUnits =
    Number(match[1]) * FAIR_BASE_UNITS_PER_COIN + Number(fraction.padEnd(FAIR_DECIMALS, '0'));
  if (baseUnits < TIP_MIN_FAIR_BASE_UNITS) return { ok: false, reason: 'too_small' };
  if (baseUnits > TIP_MAX_FAIR_BASE_UNITS) return { ok: false, reason: 'too_large' };
  return { ok: true, baseUnits };
}

/** Whether `value` is a tip amount the API accepts: an integer count of base units within the range. */
export function isTipAmount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= TIP_MIN_FAIR_BASE_UNITS &&
    value <= TIP_MAX_FAIR_BASE_UNITS
  );
}

/** FAIR base units as plain decimal text, without grouping or trailing zeros (`250000000` → `"2.5"`). */
export function formatFairBaseUnits(baseUnits: number): string {
  const whole = Math.floor(baseUnits / FAIR_BASE_UNITS_PER_COIN);
  const fraction = String(baseUnits % FAIR_BASE_UNITS_PER_COIN)
    .padStart(FAIR_DECIMALS, '0')
    .replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/**
 * Whether an Oxy account has a Peable wallet yet: its own Oxy identity key, created on its owner's devices. Only
 * its owner can create it; `unknown` is an account Oxy could not be asked about just now.
 */
export type TipWalletState = 'ready' | 'missing' | 'unknown';

/** The person on the other side of a tip, as much as the tip list shows. */
export interface TipPerson {
  id: string;
  username?: string;
  displayName?: string;
  avatar?: string | null;
}

/** A tip the creator received. */
export interface ReceivedTip {
  id: string;
  amountFairBaseUnits: number;
  postId: string | null;
  settledAt: string;
  /** `null` when the tipper's account can no longer be shown. */
  tipper: TipPerson | null;
}

/** Which wallet an account is paid to: its Oxy identity key, or a dedicated key its owner made on their device. */
export type TipWalletSource = 'identity' | 'registered';

/** `GET /tips/settings`: the viewer's own tip setting, their wallet's state and what they have received. */
export interface TipSettings {
  /** The creator's own switch. On for everyone until they turn it off; a Tip action is shown only while it is on. */
  acceptTips: boolean;
  /** `missing`: the viewer's own device makes one on their next visit; a tip to them waits for no one. */
  wallet: TipWalletState;
  walletSource: TipWalletSource | null;
  /** The public key of the dedicated wallet registered for the viewer (never a secret), for a device to compare with its own. */
  registeredWalletKey: string | null;
  /**
   * Whether `registeredWalletKey` was READ. `false` means Peable could not be asked just now, so `null` says nothing:
   * a device must never treat it as "no wallet is registered" and discard a wallet it made.
   */
  registeredWalletKeyKnown: boolean;
  received: {
    count: number;
    fairBaseUnits: number;
    recent: ReceivedTip[];
  };
}

/** `GET /tips/creators/:accountId`: whether a creator's profile and posts show the Tip action: a native account that takes tips and has a wallet. */
export interface TipEligibility {
  tipsEnabled: boolean;
}

export type TipStatus = 'pending' | 'settled' | 'failed' | 'expired';

/** One tip as its tipper (or creator) reads it. */
export interface TipSummary {
  id: string;
  status: TipStatus;
  amountFairBaseUnits: number;
  creatorId: string;
  postId: string | null;
  settledAt: string | null;
}

/** `POST /tips`: the tip, and the embedded Peable checkout to pay it in. */
export interface TipCheckout {
  tip: TipSummary;
  /** `cs_…_secret_…`: the payer's capability over the checkout, handed to Peable's sheet. Null once it cannot be paid. */
  clientSecret: string | null;
}

/** `POST /tips`'s body. */
export interface StartTipRequest {
  creatorId: string;
  amountFairBaseUnits: number;
  /** The post the tip is sent from, when it is. */
  postId?: string;
  /** Kept by the client for the attempt, so a retry finds the same tip instead of opening a second checkout. */
  idempotencyKey: string;
}

/** The codes the tip routes answer with, beside their HTTP status. */
export const TIP_ERROR_CODES = [
  'tips-unavailable',
  'creator-not-receiving',
  'self-tip',
  'invalid-amount',
  'amount-too-small',
  'blocked',
  'wallet-missing',
  'wallet-exists',
  'wallet-identity',
  'wallet-invalid',
  'idempotency-conflict',
  'not-found',
] as const;
export type TipErrorCode = (typeof TIP_ERROR_CODES)[number];

/** `POST /tips/wallet`: register the PUBLIC key of a wallet generated on the viewer's own device. */
export interface RegisterTipWalletRequest {
  /** Compressed secp256k1 public key, hex. */
  publicKey: string;
  /** Compact ECDSA signature by that key over `tipWalletProofMessage(viewerId, publicKey)`: proof of possession. */
  proof: string;
}

/** What the holder signs so Peable binds the key to THIS account (Peable `receiveKeyProofMessage`). */
export function tipWalletProofMessage(oxyUserId: string, publicKeyHex: string): string {
  return `peable:receive-key:v1:${oxyUserId}:${publicKeyHex}`;
}

/** Where the dedicated wallet key comes from on the device: a standard BIP39 phrase, then this path. Never sent anywhere. */
export const TIP_WALLET_DERIVATION_PATH = "m/9001'/0'/0'";
