/**
 * What oxy-api says when the payment provider behind Mention Plus checkout
 * refuses or cannot answer. The provider's own wording (for example a raw
 * `Peable request failed with status 429`) stays in oxy-api's logs; the app only
 * ever sees these two codes and shows its own localized copy for them.
 */
export const CHECKOUT_PROVIDER_RATE_LIMITED = 'CHECKOUT_PROVIDER_RATE_LIMITED';
export const CHECKOUT_PROVIDER_UNAVAILABLE = 'CHECKOUT_PROVIDER_UNAVAILABLE';

export type CheckoutProviderFailureKind = 'rateLimited' | 'unavailable';

export interface CheckoutProviderFailure {
  kind: CheckoutProviderFailureKind;
  /** How long oxy-api asked the payer to wait, when it said. */
  retryAfterSeconds?: number;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * The codes an Oxy client error can carry. A flat `{ error: 'CODE' }` body with
 * no sibling message surfaces as the error's `message` (not its `code`), so all
 * three places are read.
 */
function codesOf(error: Record<string, unknown>): string[] {
  const data = record(record(error.response)?.data);
  const nested = record(data?.error);
  return [error.code, error.message, data?.error, nested?.code].filter(
    (value): value is string => typeof value === 'string',
  );
}

/**
 * Classify a failed checkout request. Returns the typed provider failure for
 * oxy-api's two provider codes (and for any HTTP 429, which is a rate limit by
 * definition), and `undefined` for everything else so the caller keeps its
 * generic failure copy.
 */
export function checkoutProviderFailureOf(error: unknown): CheckoutProviderFailure | undefined {
  const source = record(error);
  if (!source) return undefined;
  const codes = codesOf(source);
  const kind: CheckoutProviderFailureKind | undefined = codes.includes(
    CHECKOUT_PROVIDER_RATE_LIMITED,
  )
    ? 'rateLimited'
    : codes.includes(CHECKOUT_PROVIDER_UNAVAILABLE)
      ? 'unavailable'
      : source.status === 429
        ? 'rateLimited'
        : undefined;
  if (!kind) return undefined;
  const data = record(record(source.response)?.data);
  const retryAfterSeconds =
    positiveNumber(record(source.details)?.retryAfterSeconds) ??
    positiveNumber(data?.retryAfterSeconds);
  return retryAfterSeconds === undefined ? { kind } : { kind, retryAfterSeconds };
}

/** The `plus.payment.*` catalog key for a provider failure. */
export function checkoutProviderMessageKey(
  failure: CheckoutProviderFailure,
): 'plus.payment.rateLimited' | 'plus.payment.providerUnavailable' {
  return failure.kind === 'rateLimited'
    ? 'plus.payment.rateLimited'
    : 'plus.payment.providerUnavailable';
}
