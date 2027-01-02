import type { HydratedPost } from '@mention/shared-types';
import type { FeedPageResponse } from './feedPageRead';
import { feedService } from './feedService';
import { fetchProfileByHandle } from './profileByHandle';
import { coverageForStat, X_HANDLE } from './statCoverage';

async function authorPosts(handle: string, limit: number, signal?: AbortSignal) {
  const profile = await fetchProfileByHandle(handle, false, signal);
  if (!profile?.id || profile.username?.toLowerCase() !== handle) return [];
  if (signal?.aborted) throw signal.reason ?? new Error('Aborted');
  const page = await feedService.getUserFeed(profile.id, { type: 'posts', limit }, { signal });
  // Profile timelines also contain other authors' thread parents and reposts.
  return page.items.filter((post) => post.user?.id === profile.id && !post.repost?.originalPost);
}

/** A bounded snapshot. Only matching, authored posts enter the shared entity cache. */
export async function readTopicSourcePage(
  descriptor: string,
  sourceHandles: string,
  signal?: AbortSignal,
): Promise<FeedPageResponse> {
  const [, topicId, statId] = descriptor.split('|');
  const coverage = coverageForStat(topicId, statId);
  const handles = sourceHandles.split(',').filter((handle) => X_HANDLE.test(handle));
  const empty = { items: [], hasMore: false, totalCount: 0 };
  if (!coverage || !handles.length || handles.length > 10) return empty;
  if (signal?.aborted) throw signal.reason ?? new Error('Aborted');

  // Up to one page per source, capped collectively for future larger source lists.
  const limit = Math.min(100, Math.floor(300 / handles.length));
  const pages = await Promise.allSettled(
    handles.map((handle) => authorPosts(handle, limit, signal)),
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
