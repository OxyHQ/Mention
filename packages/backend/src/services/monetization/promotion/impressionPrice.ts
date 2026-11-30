/**
 * What one counted view of a boosted post costs the pot.
 *
 * The price is a commercial decision that lives in the payment catalogue, not in
 * Mention (docs/boost.md, "What has to exist outside Mention"). This file is the
 * one place it enters. Until it is wired there is no price: delivery counts
 * nothing and spends nothing, so a pot can never be drained at a guessed rate.
 */

/** FAIR minor units charged to the pot per counted impression, or `null` when none is set. */
export interface ImpressionPriceSource {
  priceFair(): number | null;
}

let source: ImpressionPriceSource | null = null;

/** Wire the catalogue price. Called once at start-up by the integration, never by a request. */
export function setImpressionPriceSource(next: ImpressionPriceSource | null): void {
  source = next;
}

/** The current price, or `null` when unset or not a positive whole number of minor units. */
export function impressionPriceFair(): number | null {
  const price = source?.priceFair() ?? null;
  return price !== null && Number.isSafeInteger(price) && price > 0 ? price : null;
}
