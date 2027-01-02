/**
 * Creator tips in FairCoin (docs/tips.md): the amount rules and the wire shapes the backend and the
 * client share.
 *
 * A tip is paid by the tipper's wallet into the Peable wallet of the creator's own Oxy account. Amounts
 * are FAIR base units (1 FAIR = 10^8), what Peable's `FAIR` currency counts in; nothing is converted.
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

/** Where a creator's tip opt-in stands. `not_linked` until they start linking their Peable wallet. */
export type TipAccountStatus = 'not_linked' | 'pending' | 'active';

export type TipNetwork = 'testnet' | 'mainnet';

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

/** `GET /tips/settings`: the viewer's own tip opt-in and what they have received. */
export interface TipSettings {
  status: TipAccountStatus;
  /** The creator's own switch. It survives turning tips off, so switching back on needs no new confirmation. */
  enabled: boolean;
  /** Tips are shown on the creator's profile and posts: linked and switched on. */
  receiving: boolean;
  network: TipNetwork | null;
  confirmedAt: string | null;
  received: {
    count: number;
    fairBaseUnits: number;
    recent: ReceivedTip[];
  };
}

/** `POST /tips/settings/link`: Peable's own page, where the creator confirms their wallet. */
export interface TipAccountLink {
  url: string;
  expiresAt: string;
}

/** `GET /tips/creators/:accountId`: whether a creator's profile and posts show the Tip action. */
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
  'already-linked',
  'idempotency-conflict',
  'not-found',
] as const;
export type TipErrorCode = (typeof TIP_ERROR_CODES)[number];
