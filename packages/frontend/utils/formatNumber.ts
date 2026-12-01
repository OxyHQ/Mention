/**
 * Format number with K, M, B suffixes (Twitter-style)
 * Optimized and efficient number formatting utility
 *
 * Examples:
 * - 999 -> "999"
 * - 1,000 -> "1K"
 * - 1,500 -> "1.5K"
 * - 10,000 -> "10K"
 * - 12,500 -> "12.5K"
 * - 9,999 -> "9.9K"
 * - 1,000,000 -> "1M"
 * - 1,200,000 -> "1.2M"
 * - 1,000,000,000 -> "1B"
 */

// The rule is Bloom's (`utils/formatting.bloom`), which `.bloom` views call; TS reads it here.
// It shows one decimal whenever the value is not a whole multiple of the unit (1,500 -> "1.5K"),
// truncated, never rounded up (9,999 -> "9.9K", not "10.0K"); whole multiples stay bare.
export { formatCompactNumber } from './formatting.bloom';
