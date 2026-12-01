/**
 * The badge beside a trend's label (`hot`, `new`, or how long this run has lasted):
 * `Sources/MentionTrends/trendBadge.bloom`, the same function on the web and on Android, for this
 * file's TS importers. `getTrendBadge(trend, now = Date.now())` takes `now` in milliseconds and gives
 * `null` for no badge; its text is in the app's language when it is called.
 */
export { getTrendBadge } from '@/Sources/MentionTrends/trendBadge.bloom';
export type { TrendBadge, TrendTiming } from '@/Sources/MentionTrends/trendBadge.bloom';
