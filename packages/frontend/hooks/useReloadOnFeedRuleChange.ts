import type { FeedReadIdentity } from '@/stores/feedStaleness';
import { subscribeToFeedRankingChanges } from '@/stores/feedRankingInvalidation';
import { useEffect } from 'react';
import { subscribeToSafetyFilterChanges } from '@/stores/safetyInvalidation';
import { subscribeToReaderLanguageChanges } from '@/stores/readerLanguageInvalidation';

/**
 * A feed can remain mounted behind settings. Re-read when the server would
 * return different rows or translations. Hidden feeds check feedStaleness.
 */
export function useReloadOnFeedRuleChange(
  enabled: boolean,
  reload: () => unknown,
  feed?: FeedReadIdentity,
): void {
  useEffect(() => {
    if (!enabled) return;
    const onChange = () => {
      void reload();
    };
    const unsubscribeRanking = feed ? subscribeToFeedRankingChanges(feed, onChange) : () => {};
    const unsubscribeSafety = subscribeToSafetyFilterChanges(onChange);
    const unsubscribeLanguages = subscribeToReaderLanguageChanges(onChange);
    return () => {
      unsubscribeRanking();
      unsubscribeSafety();
      unsubscribeLanguages();
    };
  }, [enabled, reload, feed?.viewerId, feed?.type, feed?.userId]);
}
