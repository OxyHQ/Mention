import type { TrustLevel } from '@oxy.so/contracts';

/**
 * The reputation level (0..4) Oxy serves on a user, or `undefined` when the value
 * is anything else. The SDK's `User` types it only through its index signature, so
 * every reader goes through here: junk is dropped, never clamped into a badge.
 */
export function asTrustLevel(value: unknown): TrustLevel | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4
    ? (value as TrustLevel)
    : undefined;
}

/** {@link asTrustLevel} for an object that may carry a `trustLevel`. */
export function trustLevelOf(user: object | null | undefined): TrustLevel | undefined {
  return asTrustLevel((user as { trustLevel?: unknown } | null | undefined)?.trustLevel);
}
