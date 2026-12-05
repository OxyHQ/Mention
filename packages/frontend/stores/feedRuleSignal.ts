import {
  FeedRuleSignal as BloomFeedRuleSignal,
  FeedRuleSignal$changed,
  FeedRuleSignal$isStale,
  FeedRuleSignal$reset,
} from '@/Sources/MentionFeedRules/FeedRuleSignal.bloom';

/**
 * The one mechanism behind every "a rule the SERVER applies changed" authority —
 * `stores/bylineInvalidation`, `stores/readerLanguageInvalidation` and
 * `stores/feedRankingInvalidation` (`stores/safetyInvalidation` has its own,
 * `SafetyFilters`).
 *
 * Each of those owns a rule the client cannot re-apply to what it already holds,
 * so a change means asking again, and a feed has to hear about it two ways: a
 * feed still MOUNTED under the settings screen where the change was made
 * ({@link FeedRuleSignal.subscribe}, through `hooks/useReloadOnFeedRuleChange`),
 * and a feed that warm-starts later from pages read before it
 * ({@link FeedRuleSignal.isStale}, through `stores/feedStaleness`). What each
 * authority invalidates in React Query, and what counts as a change, stays in
 * the authority; only the stamp and the listeners live here.
 */
export interface FeedRuleSignal {
  /**
   * Whether a feed read at `readAt` predates the last change. Inclusive for the
   * reason `isFeedCacheStale` in `engagementInvalidation` documents: two
   * `Date.now()` stamps can share a millisecond, and a read made no later than
   * the change cannot be known to reflect it.
   */
  isStale: (readAt: number) => boolean;
  /** Subscribe a mounted feed so it reads again on a change. Returns the unsubscribe. */
  subscribe: (listener: () => void) => () => void;
  /** Record a change now and tell every mounted feed. */
  notify: () => void;
  /** Forget the recorded change — for tests, and for a viewer switch. */
  reset: () => void;
}

// Each signal is a `FeedRuleSignal` of `Sources/MentionFeedRules/FeedRuleSignal.bloom` (Android reads
// the same class); this file is its TS facade.
export function createFeedRuleSignal(): FeedRuleSignal {
  const signal = new BloomFeedRuleSignal();
  return {
    isStale: (readAt) => FeedRuleSignal$isStale(signal, readAt),
    subscribe: (listener) => signal.$subscribe(['generation'], listener),
    notify: () => FeedRuleSignal$changed(signal),
    reset: () => FeedRuleSignal$reset(signal),
  };
}
