import type { HydratedPost } from '@mention/shared-types';
import { queryClient } from '@/lib/queryClient';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { type FeedReadIdentity, isFeedReadStale } from '@/stores/feedStaleness';
import type { FeedPageResponse } from './feedPageRead';
import { feedService } from './feedService';
import { fetchProfileByHandle } from './profileByHandle';
import { coverageForStat, X_HANDLE } from './statCoverage';

// Two statistics often share a source. Reuse successful snapshots briefly,
// respecting the same viewer, privacy and language invalidations as a profile.
// Never share the navigation's AbortSignal with another in-flight read.
const SOURCE_FRESH_MS = 60_000;

async function authorPosts(
  feed: FeedReadIdentity,
  handle: string,
  limit: number,
  signal?: AbortSignal,
) {
  const key = viewerQueryKeys.topicSourcePosts(feed.viewerId, handle, limit);
  const cached = queryClient.getQueryState<HydratedPost[]>(key);
  if (
    cached?.data &&
    !cached.isInvalidated &&
    Date.now() - cached.dataUpdatedAt < SOURCE_FRESH_MS &&
    !isFeedReadStale(feed, cached.dataUpdatedAt)
  )
    return cached.data;

  const profile = await fetchProfileByHandle(handle, false, signal);
  if (!profile?.id || profile.username?.toLowerCase() !== handle) return [];
  if (signal?.aborted) throw signal.reason ?? new Error('Aborted');
  const page = await feedService.getUserFeed(profile.id, { type: 'posts', limit }, { signal });
  // Profile timelines also contain other authors' thread parents and reposts.
  const posts = page.items.filter(
    (post) => post.user?.id === profile.id && !post.repost?.originalPost,
  );
  if (!signal?.aborted && posts.length) queryClient.setQueryData(key, posts);
  return posts;
}

/** A bounded snapshot. Only matching, authored posts enter the shared entity cache. */
export async function readTopicSourcePage(
  feed: FeedReadIdentity,
  sourceHandles: string,
  signal?: AbortSignal,
): Promise<FeedPageResponse> {
  const [, topicId, statId] = feed.type.split('|');
  const coverage = coverageForStat(topicId, statId);
  const handles = sourceHandles.split(',').filter((handle) => X_HANDLE.test(handle));
  const empty = { items: [], hasMore: false, totalCount: 0 };
  if (!coverage || !handles.length || handles.length > 10) return empty;
  if (signal?.aborted) throw signal.reason ?? new Error('Aborted');

  // Up to one page per source, capped collectively for future larger source lists.
  const limit = Math.min(100, Math.floor(300 / handles.length));
  const pages = await Promise.allSettled(
    handles.map((handle) => authorPosts(feed, handle, limit, signal)),
  );
  if (signal?.aborted) throw signal.reason ?? new Error('Aborted');
  const byId = new Map<string, HydratedPost>();
  for (const page of pages) {
    if (page.status === 'rejected') continue;
    for (const post of page.value) {
      if (post.id && coverage.postFilter(post)) byId.set(post.id, post);
    }
  }
  // A failed read must not be mistaken for a confirmed absence of coverage.
  const failure = pages.find((page) => page.status === 'rejected');
  if (failure && !byId.size) throw failure.reason;

  const items = [...byId.values()].sort(
    (a, b) => Date.parse(b.metadata.createdAt) - Date.parse(a.metadata.createdAt),
  );
  return { items, totalCount: items.length, hasMore: false };
}
