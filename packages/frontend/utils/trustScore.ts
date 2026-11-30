/**
 * The reputation percentage (0..100) Oxy serves on a user, or `undefined` when the
 * value is anything else. The SDK's `User` types it only through its index
 * signature, so every reader goes through here: junk is dropped, never clamped
 * into a badge.
 */
export function asTrustScore(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
    ? value
    : undefined;
}

/** {@link asTrustScore} for an object that may carry a `trustScore`. */
export function trustScoreOf(user: object | null | undefined): number | undefined {
  return asTrustScore((user as { trustScore?: unknown } | null | undefined)?.trustScore);
}
