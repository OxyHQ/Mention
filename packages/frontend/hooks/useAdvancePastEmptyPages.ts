import { useEffect, useRef, useState } from 'react';

/** Pages read on the reader's behalf before an empty list is left as it is. */
export const MAX_EMPTY_PAGE_ADVANCES = 4;

/**
 * Read on past pages that hold nothing to show.
 *
 * A page can arrive empty while its feed continues: the server withholds what
 * this viewer may not be served after it has taken the page. A list with no rows
 * has no end for the reader to reach, so nothing would ever ask for the next
 * one. Bounded, and the budget starts again with another feed or once rows are on
 * screen.
 */
export function useAdvancePastEmptyPages({
  feedKey,
  empty,
  hasMore,
  isLoading,
  failed,
  loadMore,
}: {
  feedKey: string;
  empty: boolean;
  hasMore: boolean;
  isLoading: boolean;
  failed: boolean;
  loadMore: () => unknown;
}): void {
  const budget = useRef({ feedKey, used: 0 });
  // Requests of ours that have returned. A page can start and finish between two
  // renders, leaving every flag below as it was; this still moves.
  const [returned, setReturned] = useState(0);
  const loadMoreRef = useRef(loadMore);
  useEffect(() => {
    loadMoreRef.current = loadMore;
  }, [loadMore]);
  useEffect(() => {
    if (!empty || budget.current.feedKey !== feedKey) budget.current = { feedKey, used: 0 };
    if (!empty || !hasMore || isLoading || failed) return;
    if (budget.current.used >= MAX_EMPTY_PAGE_ADVANCES) return;
    // Asked on a later task: a store announces a page before the call that fetched
    // it has returned, so the caller's own in-flight gate may still be closed.
    const timer = setTimeout(async () => {
      budget.current.used += 1;
      try {
        await loadMoreRef.current();
      } finally {
        setReturned((count) => count + 1);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [feedKey, empty, hasMore, isLoading, failed, returned]);
}
