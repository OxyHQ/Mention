import {
  MAX_STORY_HIGHLIGHT_ITEMS,
  MAX_STORY_HIGHLIGHT_TITLE_LENGTH,
  type CreateStoryHighlightRequest,
  type HydratedStory,
  type HydratedStoryHighlight,
  type StoryArchiveResponse,
  type StoryHighlightResponse,
  type StoryHighlightsResponse,
  type UpdateStoryHighlightRequest,
} from '@mention/shared-types/story';
import { type QueryClient, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { authenticatedClient } from '@/utils/api';
import { storySession } from './storySession';

const base = '/stories/highlights';
const detail = (id: string) => `${base}/${encodeURIComponent(id)}`;

export function useStoryReader() {
  return useSyncExternalStore(subscribeAccount, currentAccountId, () => null);
}

// Cancel in-flight work on either unmount or an account switch. Rechecking the
// id alone would accept a stale response if A switched to B and back to A.
async function read<T>(viewer: string, signal: AbortSignal, path: string, cursor?: string) {
  if (signal.aborted) throw new Error('Story read cancelled');
  const session = storySession(viewer);
  if (!session) throw new Error('Story reader changed');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort);
  session.signal.addEventListener('abort', abort);
  try {
    const { data } = await authenticatedClient.get<T>(path, {
      signal: controller.signal,
      ...(cursor ? { params: { cursor } } : {}),
    });
    if (controller.signal.aborted) throw new Error('Story read cancelled');
    return data;
  } finally {
    signal.removeEventListener('abort', abort);
    session.signal.removeEventListener('abort', abort);
    session.onClosed();
  }
}

export function uniqueStories(items: HydratedStory[]) {
  const ids = new Set<string>();
  return items.filter(({ id }) => !ids.has(id) && ids.add(id));
}

export function orderedStories(items: HydratedStory[]) {
  return uniqueStories(items).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export function useStoryArchive(viewer: string) {
  return useInfiniteQuery({
    queryKey: viewerQueryKeys.storyArchive(viewer),
    queryFn: ({ signal, pageParam }) =>
      read<StoryArchiveResponse>(viewer, signal, '/stories/archive', pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }, _pages, _cursor, cursors) =>
      nextCursor && !cursors.includes(nextCursor) ? nextCursor : undefined,
    retry: false,
    gcTime: 0,
    select: (data) => uniqueStories(data.pages.flatMap((page) => page.items)),
  });
}

export function useStoryHighlights(viewer: string, author: string) {
  return useQuery({
    queryKey: viewerQueryKeys.storyHighlights(viewer, author),
    queryFn: async ({ signal }) => {
      const path = `${base}/users/${encodeURIComponent(author)}`;
      return (await read<StoryHighlightsResponse>(viewer, signal, path)).highlights;
    },
    retry: false,
    gcTime: 0,
  });
}

export async function readHighlight(
  viewer: string,
  author: string,
  id: string,
  signal: AbortSignal,
) {
  const data = await read<StoryHighlightResponse>(viewer, signal, detail(id));
  if (data.highlight.id !== id || data.user.id !== author || data.isOwn !== (viewer === author)) {
    throw new Error('Highlight unavailable');
  }
  return data;
}

export type HighlightCover = { storyId?: string; mediaId?: string; url?: string };

export function highlightFields(title: string, items: HydratedStory[], cover: HighlightCover) {
  const storyIds = orderedStories(items).map((story) => story.id);
  const name = title.trim();
  if (
    !name ||
    name.length > MAX_STORY_HIGHLIGHT_TITLE_LENGTH ||
    !storyIds.length ||
    storyIds.length > MAX_STORY_HIGHLIGHT_ITEMS
  )
    return null;
  const fields: CreateStoryHighlightRequest = { title: name, storyIds };
  if (cover.mediaId) fields.coverMediaId = cover.mediaId;
  else if (cover.storyId && storyIds.includes(cover.storyId)) fields.coverStoryId = cover.storyId;
  return fields;
}

type Change =
  | { action: 'create'; fields: CreateStoryHighlightRequest }
  | { action: 'update'; id: string; fields: UpdateStoryHighlightRequest }
  | { action: 'delete'; id: string };

/** A write is never queued, replayed, or applied to another reader's cache. */
export async function saveHighlight(
  client: QueryClient,
  viewer: string,
  signal: AbortSignal,
  change: Change,
) {
  if (signal.aborted || currentAccountId() !== viewer) return;
  let saved: HydratedStoryHighlight | undefined;
  if (change.action === 'delete') {
    await authenticatedClient.delete(detail(change.id), { signal });
  } else {
    const { data } =
      change.action === 'update'
        ? await authenticatedClient.patch<StoryHighlightResponse>(
            detail(change.id),
            change.fields,
            { signal },
          )
        : await authenticatedClient.post<StoryHighlightResponse>(base, change.fields, { signal });
    if (
      !data?.isOwn ||
      data.user.id !== viewer ||
      !data.highlight?.id ||
      (change.action === 'update' && data.highlight.id !== change.id)
    )
      throw new Error('Highlight not saved');
    saved = data.highlight;
  }
  if (signal.aborted || currentAccountId() !== viewer) return;
  const key = viewerQueryKeys.storyHighlights(viewer, viewer);
  // Cancel a list read started before this change so it can't restore old covers.
  await client.cancelQueries({ queryKey: key, exact: true });
  if (signal.aborted || currentAccountId() !== viewer) return;
  client.setQueryData<HydratedStoryHighlight[]>(key, (list) => {
    if (!list) return undefined;
    if (change.action === 'delete') return list.filter((h) => h.id !== change.id);
    if (!saved) return list;
    const result = saved;
    return list.some((h) => h.id === result.id)
      ? list.map((h) => (h.id === result.id ? result : h))
      : [result, ...list];
  });
  void client.invalidateQueries({ queryKey: key });
}
