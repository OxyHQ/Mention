import { formatCompactNumber as compactNumber } from '@/Sources/MentionCore/CompactNumber.bloom';

/**
 * Format a number with compact notation (Twitter-style): `Sources/MentionCore/CompactNumber.bloom`,
 * the same function on the web and on Android, for this file's TS importers.
 *
 * - 999 -> "999", 1,000 -> "1K", 1,500 -> "1.5K", 9,999 -> "9.9K" (floored: never a threshold the
 *   number has not reached), 1,000,000 -> "1M", 1,000,000,000 -> "1B"
 *
 * @param num - The number to format; anything that is not a finite number reads "0"
 * @returns Formatted string (e.g., "1.2K", "5M", "1B")
 */
export function formatCompactNumber(num: number): string {
  if (typeof num !== 'number' || !Number.isFinite(num)) {
    return '0';
  }
  return compactNumber(num);
}
