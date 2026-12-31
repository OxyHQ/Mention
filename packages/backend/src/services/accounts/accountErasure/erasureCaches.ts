/**
 * The Redis half of an erasure: every cache key Mention derives from an account id.
 *
 * Redis is a cache here, never the record, so this is best-effort. Each helper
 * already degrades to a no-op when Redis is unavailable. A key this misses expires
 * on its own TTL: most per-account ones (viewer relations, recent topics) last
 * hours; the video watch progress and co-watch session list
 * (`services/watch/videoSignals.ts`) last up to 14 days, which is why they are
 * dropped here and not left to expire.
 *
 * Keys that cannot be found from the account id are not listed here, because they
 * would need a keyspace SCAN: a per-post view marker (`viewseen:<post>:<viewer>`,
 * 24 hours), the anonymous feed pages and the search overview (minutes). They hold
 * no content of their own and expire on their TTL; `docs/account-erasure.md` says so.
 */

import { invalidate as invalidateUserSummary } from '../userSummaryCache';
import { invalidateFediverseSharing } from '../../federation/fediverseSharing';
import { feedSeenPostsService } from '../../feed/FeedSeenPostsService';
import { invalidateViewerRelations } from '../../../utils/privacyHelpers';
import { clearRecentTopics } from '../../feed/viewerRecentTopics';
import { invalidateViewerLanguages } from '../../../utils/viewerLanguage';
import { invalidateOxyAuthorVisibility } from '../oxyAuthorVisibilityCache';
import { forgetViewerVideoSignals } from '../../watch/videoSignals';
import { purgeProfilePages } from '../../webshell/profilePageEdgePurge';

/** Drop every cache entry keyed by the account. Returns how many helpers ran. */
export async function dropAccountCaches(
  oxyUserId: string,
  username: string | null = null,
): Promise<number> {
  const operations: Array<() => Promise<unknown>> = [
    // The erased account's profile page, in the origin's caches and at the edge: Oxy answers 404 for it at once, and the edge went on
    // serving the page for over an hour.
    () => purgeProfilePages({ oxyUserId, usernames: [username] }, 'account_erased'),
    () => invalidateUserSummary([oxyUserId]),
    () => invalidateFediverseSharing(oxyUserId),
    () => invalidateViewerRelations(oxyUserId),
    () => feedSeenPostsService.clearSeenPosts(oxyUserId),
    () => clearRecentTopics(oxyUserId),
    () => invalidateViewerLanguages([oxyUserId]),
    () => invalidateOxyAuthorVisibility([oxyUserId]),
    () => forgetViewerVideoSignals(oxyUserId),
  ];
  const settled = await Promise.allSettled(operations.map((operation) => operation()));
  return settled.filter((outcome) => outcome.status === 'fulfilled').length;
}
