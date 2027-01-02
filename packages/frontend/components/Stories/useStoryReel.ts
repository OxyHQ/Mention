import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { HydratedStory, StoryTrayUser } from '@mention/shared-types/story';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { currentAccountId } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { updateStoryItem } from './storyActionService';
import { readStoryReel, type StoryRequest } from './storyReel';
import { storyReceipts } from './storyService';
import { firstStory, storyPosition, storySchedule, type StoryCursor } from './tray';

/** One mounted reader and target. Only the server's current response grants access. */
export function useStoryReel(
  request: StoryRequest,
  close?: (author: StoryTrayUser['user']) => void,
) {
  const client = useQueryClient();
  const { viewer } = request;
  const query = useQuery({
    queryKey:
      request.source === 'profile'
        ? viewerQueryKeys.profileStories(viewer, request.author)
        : viewerQueryKeys.storyLink(viewer, request.id),
    queryFn: ({ signal }) => readStoryReel(request, signal),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
  });
  // A denied read must hide any previous result, including a warm profile.
  const data = query.isFetchedAfterMount && query.isSuccess ? query.data : undefined;
  const schedule = useMemo(() => storySchedule(data), [data]);
  const { users } = useSyncExternalStore(schedule.subscribe, schedule.read, schedule.read);
  const group = users[0];
  const [selected, setSelected] = useState<StoryCursor | null>();
  const cursor =
    selected === undefined && request.source === 'link' && group
      ? { author: group.user.id, item: request.id }
      : (selected ?? null);
  const position = storyPosition(users, cursor);
  const receipts = useRef<ReturnType<typeof storyReceipts> | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      receipts.current?.stop();
      receipts.current = null;
    };
  }, []);

  function onSeen(item: HydratedStory) {
    if (
      !mounted.current ||
      !viewer ||
      currentAccountId() !== viewer ||
      !position ||
      position.group.isOwn ||
      item.seen ||
      item.id !== position.item.id
    )
      return;
    const owner = position.group.user.id;
    receipts.current ??= storyReceipts(viewer, (ids) => {
      for (const id of ids) {
        updateStoryItem(client, viewer, owner, id, (entry) => ({ ...entry, seen: true }));
      }
    });
    receipts.current.add(item.id);
  }
  function select(next: StoryCursor | null) {
    if (!mounted.current || currentAccountId() !== viewer) return;
    if (!next) {
      receipts.current?.finish();
      receipts.current = null;
      if (group) close?.(group.user);
    }
    setSelected(next);
  }
  return {
    group,
    closed: selected === null,
    open: () => select(firstStory(group)),
    dialog: position
      ? { position, select, onSeen: viewer && !group.isOwn ? onSeen : undefined }
      : null,
    pending: query.isPending || (!query.isFetchedAfterMount && query.isFetching),
    error: query.error,
    retry: async () => {
      if (mounted.current && currentAccountId() === viewer) await query.refetch();
    },
  };
}
