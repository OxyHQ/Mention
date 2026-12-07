/**
 * The safety-filter signal is `Sources/MentionFeedRules/SafetyFilters.bloom`, read by `.bloom` views
 * (privacy.bloom calls `SafetyFilters.shared.changed()`) and by TS through `stores/safetyInvalidation`,
 * its facade. These pin what the facade's own test cannot see: a change made on the store itself
 * reaches the query client the facade wired, and the store's rules a `.bloom` reader relies on.
 */
import { queryClient } from '@/lib/queryClient';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  SafetyFilters$$shared as store,
  SafetyFilters$changed,
} from '@/Sources/MentionFeedRules/SafetyFilters.bloom';
import {
  isFeedCacheStaleForSafety,
  resetSafetyInvalidation,
  subscribeToSafetyFilterChanges,
} from '../safetyInvalidation';

const VIEWER_ID = 'viewer-a';

const wasInvalidated = (key: readonly unknown[]) =>
  queryClient.getQueryState(key)?.isInvalidated === true;

describe('the SafetyFilters store behind the facade', () => {
  beforeEach(() => {
    resetSafetyInvalidation();
    queryClient.clear();
  });

  afterAll(() => {
    queryClient.clear();
  });

  it('a change made on the store, as a .bloom view makes it, reaches the query client', () => {
    const search = viewerQueryKeys.search(VIEWER_ID, 'posts', 'cats', true);
    const notifications = viewerQueryKeys.notifications(VIEWER_ID);
    const unrelated = viewerQueryKeys.scheduledPosts(VIEWER_ID);
    for (const key of [search, notifications, unrelated]) queryClient.setQueryData(key, []);
    const listener = jest.fn();
    const unsubscribe = subscribeToSafetyFilterChanges(listener);

    SafetyFilters$changed(store);

    expect(wasInvalidated(search)).toBe(true);
    expect(wasInvalidated(notifications)).toBe(true);
    expect(wasInvalidated(unrelated)).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('wakes a reader for each change, however close together (two in one millisecond)', () => {
    const before = Date.now() - 1;
    const listener = jest.fn();
    const unsubscribe = subscribeToSafetyFilterChanges(listener);

    SafetyFilters$changed(store);
    SafetyFilters$changed(store);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(isFeedCacheStaleForSafety(before)).toBe(true);
    expect(isFeedCacheStaleForSafety(Date.now() + 1)).toBe(false);
    unsubscribe();
  });

  it('a reset makes every retained cache current again, and wakes nobody', () => {
    SafetyFilters$changed(store);
    const listener = jest.fn();
    const unsubscribe = subscribeToSafetyFilterChanges(listener);

    resetSafetyInvalidation();

    expect(isFeedCacheStaleForSafety(1)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});
