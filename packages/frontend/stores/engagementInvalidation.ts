import type { FeedType } from '@mention/shared-types';
import { queryClient } from '@/lib/queryClient';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  type EngagementKind,
  EngagementWrites$$shared as store,
  EngagementWrites$changed,
  EngagementWrites$isStale,
  EngagementWrites$reset,
  engagementKind,
} from '@/Sources/MentionFeedRules/EngagementWrites.bloom';

/**
 * The single authority for "an engagement write changed which posts a list
 * contains".
 *
 * Liking, boosting and saving all do two things: they change the post itself
 * (handled optimistically by `postsStore.updatePostEverywhere`, which is why the
 * button flips instantly everywhere) and they change the MEMBERSHIP of a list on
 * another surface — the viewer's likes tab, boosts tab, and saved screen. The
 * second half has no optimistic path: those lists are server-ordered and paged,
 * so the only correct response is to let their caches know they are out of date.
 *
 * Mention holds those lists in TWO kinds of read cache, which answer a write
 * differently:
 *
 *   * The saved screen (`app/(app)/saved.tsx`) is an ordinary React Query list,
 *     invalidated like one.
 *   * Every `<Feed>` surface, including the profile likes and boosts tabs, is a
 *     feed cache — a feed query (`hooks/useFeedQuery`) on web and for scoped
 *     feeds, SQLite on native — that warm-starts a remount from the pages it
 *     holds. Neither kind is ever invalidated wholesale: each judges its held
 *     read against the write times recorded here (`stores/feedStaleness`) and
 *     reads page 1 again only when a write postdates it.
 *
 * So a write has to speak to both, and it must do so from ONE place or the two
 * will drift — which is exactly how this broke: the saved screen was told and
 * the likes/boosts tabs were not. `invalidateEngagementLists` is that place, and
 * `postsStore` calls it from every engagement write that succeeds.
 *
 * Nothing here needs the viewer's id. Only the acting viewer's own lists can
 * change, and an account switch already clears the whole React Query client —
 * every feed query with it — and the SQLite feeds, so "this family, whoever it
 * belongs to" and "this family, for the signed-in viewer" describe the same
 * entries.
 *
 * The record itself is `EngagementWrites` (`Sources/MentionFeedRules/EngagementWrites.bloom`),
 * shared with Android; this file is its TS facade and wires the saved screen's React Query list.
 *
 * This module is the authority for ENGAGEMENT writes only. A lane write — moving
 * a post between lanes, changing a lane's `displayMode`, muting one — changes
 * list membership too, but it is a different write class reaching different
 * surfaces, and `stores/laneInvalidation` owns it. Both must be consulted by any
 * feed deciding whether its held read is still good; neither subsumes the
 * other.
 */
export type { EngagementKind };

// The saved screen is the one engagement list React Query owns; the likes and boosts tabs are
// `<Feed>` surfaces and read the write times instead.
store.invalidateSaved = () => {
  void queryClient.invalidateQueries({
    predicate: (query) => viewerQueryKeys.isFamily(query.queryKey, 'saved-posts'),
  });
};

/**
 * The engagement whose writes change this feed's membership, or `null` when no
 * engagement can. A likes or boosts feed changes only with the writes of the
 * account it lists, so the viewer has to be that account; the saved feed is the
 * viewer's own.
 */
export function engagementKindForFeed(
  type: FeedType,
  userId: string | undefined,
  viewerId: string | undefined,
): EngagementKind | null {
  return engagementKind(type, userId, viewerId) ?? null;
}

/**
 * Whether a feed cache retained at `retainedAt` predates the write it must show.
 *
 * The bound is INCLUSIVE (see `EngagementWrites.isStale`): a retain and a write
 * about a millisecond apart can carry the same `Date.now()`, and
 * `hooks/__tests__/engagementListRevalidation.test.tsx` failed on CI when `<`
 * read them as "already reflects it".
 */
export function isFeedCacheStale(
  type: FeedType,
  userId: string | undefined,
  viewerId: string | undefined,
  retainedAt: number,
): boolean {
  const kind = engagementKind(type, userId, viewerId);
  return kind === undefined ? false : EngagementWrites$isStale(store, kind, retainedAt);
}

/**
 * Record that an engagement write landed, and tell React Query about the lists
 * it owns. Call this only after the server has accepted the write: a failed
 * command leaves every list exactly as the caches already have it.
 */
export function invalidateEngagementLists(kind: EngagementKind): void {
  EngagementWrites$changed(store, kind);
}

/** Drop the recorded writes. For tests, and for a viewer switch that clears both caches. */
export function resetEngagementInvalidation(): void {
  EngagementWrites$reset(store);
}
