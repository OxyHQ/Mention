import type { HydratedStory, StoryResponse, StoryTrayUser } from '@mention/shared-types/story';
import type { QueryClient } from '@tanstack/react-query';
import { currentAccountId } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { authenticatedClient } from '@/utils/api';
import { normalizeApiError } from '@/utils/apiError';

export type StoryAction = {
  client: QueryClient;
  viewer: string;
  owner: string;
  item: HydratedStory;
  signal: AbortSignal;
};

export function validAction({ viewer, signal }: StoryAction) {
  return !signal.aborted && currentAccountId() === viewer;
}

export function storyPath(id: string) {
  return `/stories/${encodeURIComponent(id)}`;
}

// An address can open at a sibling item. Patch every matching reel the reader
// already has, never a different reader's cache or an anonymous preview.
function updateReels(
  client: QueryClient,
  viewer: string,
  owner: string,
  id: string,
  update: (items: HydratedStory[]) => HydratedStory[],
) {
  if (currentAccountId() !== viewer) return;
  const tray = viewerQueryKeys.storyTray(viewer);
  // Only the link key is a prefix here. A Home refresh intentionally uses the
  // tray prefix to include Syra rooms, which are not story reels.
  for (const filter of [
    { queryKey: tray, exact: true },
    { queryKey: viewerQueryKeys.profileStories(viewer, owner), exact: true },
    { queryKey: viewerQueryKeys.storyLink(viewer) },
  ]) {
    for (const [key, groups] of client.getQueriesData<StoryTrayUser[]>(filter)) {
      const reel = groups?.find(
        (group) => group.user.id === owner && group.isOwn === (viewer === owner),
      );
      if (!groups || !reel?.items.some((item) => item.id === id)) continue;
      // setQueryData marks a query successful. A write from another screen
      // cannot grant access to a denied reel or replace its permission check.
      if (filter.queryKey !== tray) {
        const state = client.getQueryState(key);
        if (state?.status !== 'success') continue;
        if (state.fetchStatus !== 'idle') {
          void client.invalidateQueries({ queryKey: key, exact: true });
          continue;
        }
      }
      // A refresh that started before this write must not resurrect a deleted
      // item or put back the old heart. Do not interrupt unrelated reels.
      void client.cancelQueries({ queryKey: key, exact: true });
      const items = update(reel.items);
      client.setQueryData(
        key,
        groups.flatMap((group) => {
          if (group !== reel) return [group];
          return items.length ? [{ ...group, items }] : [];
        }),
      );
    }
  }
}

export function updateStoryItem(
  client: QueryClient,
  viewer: string,
  owner: string,
  id: string,
  update: (item: HydratedStory) => HydratedStory,
) {
  updateReels(client, viewer, owner, id, (items) =>
    items.map((item) => (item.id === id ? update(item) : item)),
  );
}

export async function setStoryLiked(action: StoryAction, liked: boolean) {
  const { item, owner, viewer, client, signal } = action;
  if (owner === viewer || !validAction(action)) return;
  const path = `${storyPath(item.id)}/like`;
  if (liked) await authenticatedClient.post(path, undefined, { signal });
  else await authenticatedClient.delete(path, { signal });
  if (!validAction(action)) return;
  updateStoryItem(client, viewer, owner, item.id, (entry) => ({ ...entry, liked }));
}

// Only the server can lift a reveal. A failed re-read is not a failed reply:
// the private mention already went through and must never be replayed.
export async function refreshReveal(action: StoryAction) {
  const { item, owner, viewer, client, signal } = action;
  if (item.revealed !== false || !validAction(action)) return;
  const { data } = await authenticatedClient.get<StoryResponse>(storyPath(item.id), { signal });
  if (
    !validAction(action) ||
    data.story.id !== item.id ||
    data.story.revealed !== true ||
    (data.reel && data.reel.user.id !== owner)
  )
    return;
  updateStoryItem(client, viewer, owner, item.id, (entry) => ({
    ...data.story,
    seen: entry.seen || data.story.seen,
  }));
}

export async function deleteStory(action: StoryAction) {
  const { item, owner, viewer, client, signal } = action;
  if (owner !== viewer || !validAction(action)) return;
  await authenticatedClient.delete(storyPath(item.id), { signal });
  if (!validAction(action)) return;
  updateReels(client, viewer, owner, item.id, (items) =>
    items.filter((entry) => entry.id !== item.id),
  );
  void client.invalidateQueries({ queryKey: viewerQueryKeys.storyArchive(viewer) });
  void client.invalidateQueries({ queryKey: viewerQueryKeys.storyHighlights(viewer, owner) });
}

export async function muteStoryAuthor(action: StoryAction) {
  const { owner, viewer, client, signal } = action;
  if (owner === viewer || !validAction(action)) return;
  await authenticatedClient.post(`/stories/mutes/${encodeURIComponent(owner)}`, undefined, {
    signal,
  });
  if (!validAction(action)) return;
  const key = viewerQueryKeys.storyTray(viewer);
  await client.cancelQueries({ queryKey: key, exact: true });
  if (!validAction(action)) return;
  client.setQueryData<StoryTrayUser[]>(key, (groups) =>
    groups?.filter((group) => group.user.id !== owner),
  );
}

export async function reportStory(action: StoryAction, categories: string[], details?: string) {
  if (action.owner === action.viewer || !validAction(action)) return;
  try {
    await authenticatedClient.post(
      '/reports',
      {
        reportedType: 'story',
        reportedId: action.item.id,
        categories,
        details,
      },
      { signal: action.signal },
    );
  } catch (error) {
    // The reports service treats an already-submitted report as success.
    if (normalizeApiError(error).status !== 409) throw error;
  }
}
