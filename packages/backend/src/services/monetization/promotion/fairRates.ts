/**
 * FairCoin against the money people read prices in.
 *
 * Oxy's base currency is FairCoin, so a pot is stored in FAIR and shown in the
 * viewer's own currency. The rate itself is not Mention's to invent: it comes
 * from Peable (docs/boost.md, "What has to exist outside Mention"). This file is
 * the one place that wiring lands; until it is wired no rate exists, the pot is
 * shown in FAIR only and no contribution can start, so nothing is ever priced
 * from a guessed number.
 */

/** Minor units of FairCoin in one FAIR. */
export const FAIR_MINOR_UNITS = 100_000_000;

/** A source of the value of one FAIR in a fiat currency (ISO 4217, upper case). */
export interface FairRateSource {
  /** Fiat units per 1 FAIR, or `null` when the currency is not quoted. */
  fiatPerFair(currency: string): Promise<number | null>;
}

let source: FairRateSource | null = null;

/** Wire the rate source (Peable). Called once at start-up by the integration, never by a request. */
export function setFairRateSource(next: FairRateSource | null): void {
  source = next;
}

export async function fiatPerFair(currency: string): Promise<number | null> {
  if (!source) return null;
  const rate = await source.fiatPerFair(currency);
  return rate !== null && Number.isFinite(rate) && rate > 0 ? rate : null;
}

/** What `amountFair` (minor units) is worth in `currency`, rounded to cents; `null` with no rate. */
export async function fairToFiat(amountFair: number, currency: string): Promise<number | null> {
  const rate = await fiatPerFair(currency);
  return rate === null ? null : Math.round((amountFair / FAIR_MINOR_UNITS) * rate * 100) / 100;
}

/** The smallest FAIR amount (minor units, rounded up) worth at least `fiatAmount` of `currency`; `null` with no rate. */
export async function fiatToFairCeil(fiatAmount: number, currency: string): Promise<number | null> {
  const rate = await fiatPerFair(currency);
  return rate === null ? null : Math.ceil((fiatAmount / rate) * FAIR_MINOR_UNITS);
}
