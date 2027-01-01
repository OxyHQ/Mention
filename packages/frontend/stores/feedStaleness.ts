import { isFeedCacheStaleForRanking } from './feedRankingInvalidation';
import type { FeedQueryIdentity } from '@/lib/viewerQueryKeys';
import { isFeedCacheStale } from '@/stores/engagementInvalidation';
import { isLaneFeedCacheStale } from '@/stores/laneInvalidation';
import { isFeedCacheStaleForSafety } from '@/stores/safetyInvalidation';
import { isFeedCacheStaleForReaderLanguages } from '@/stores/readerLanguageInvalidation';

/** The feed whose held read is being judged, and who is reading it. */
export interface FeedReadIdentity extends FeedQueryIdentity {
  viewerId?: string;
}

/**
 * Memory and SQLite must make the same decision when a feed was hidden
 * during a change to engagement, lanes, safety, language or ranking.
 */
export function isFeedReadStale(feed: FeedReadIdentity, readAt: number): boolean {
  return (
    isFeedCacheStale(feed.type, feed.userId, feed.viewerId, readAt) ||
    isLaneFeedCacheStale(feed.userId, feed.viewerId, feed.filters?.laneId, readAt) ||
    isFeedCacheStaleForSafety(readAt) ||
    isFeedCacheStaleForReaderLanguages(readAt) ||
    isFeedCacheStaleForRanking(feed, readAt)
  );
}
