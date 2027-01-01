import { useEffect, useMemo, useReducer } from 'react';
import { useEntities } from '@oxy.so/bloom-data';
import type { StoryRoomPerson } from '@oxy.so/bloom/chat-list';
import { User, useAuth } from '@oxy.so/services/ui/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getAvatarUrl, useRoomUsers } from '@/hooks/useRoomUsers';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { useLiveRoomsStore } from '@/stores/liveRoomsStore';
import { readFollowingRooms, withRoomPeople, type FollowingRoom } from './followingRooms';
import { watchFollowingRooms } from './followingRoomSignals';
import { readStoryTray } from './storyService';

const NO_ROOMS: FollowingRoom[] = [];

// Switching tabs may remount the scrolling header. Keep the last good read,
// but recheck on returning from a screen where live signals were suspended.
const TRAY_QUERY = {
  retry: false,
  staleTime: 5000,
  gcTime: 30_000,
  refetchOnWindowFocus: 'always',
  refetchOnReconnect: 'always',
} as const;

export function useHomeStories(viewer: string, active: boolean) {
  const { oxyServices } = useAuth();
  const client = useQueryClient();
  const [revision, renew] = useReducer((value: number) => value + 1, 0);
  const stories = useQuery({
    ...TRAY_QUERY,
    queryKey: viewerQueryKeys.storyTray(viewer),
    queryFn: ({ signal }) => readStoryTray(viewer, signal),
    enabled: active,
  });
  const query = useQuery({
    ...TRAY_QUERY,
    queryKey: viewerQueryKeys.storyRooms(viewer),
    queryFn: ({ signal }) => readFollowingRooms(viewer, signal),
    enabled: active,
  });

  useEffect(() => {
    if (!active) return;
    function refresh() {
      void client.refetchQueries(
        { queryKey: viewerQueryKeys.storyRooms(viewer), exact: true, type: 'active' },
        { cancelRefetch: false },
      );
    }
    // A new linked session may have missed a signal while the old one closed.
    if (revision > 0) refresh();
    return watchFollowingRooms(viewer, oxyServices, refresh, renew);
  }, [active, client, oxyServices, viewer, revision]);

  // Hide a dismissed room immediately, even before the next Syra signal.
  const hidden = useLiveRoomsStore((state) => state.hiddenRoomIds);
  const listed = useMemo(
    () =>
      active && query.data ? query.data.filter((room) => !hidden.includes(room.id)) : NO_ROOMS,
    [active, hidden, query.data],
  );
  // A single Oxy lookup warms the host and speaker records missing from the
  // active reader's store. Listener identities are never requested.
  const ids = useMemo(() => [...new Set(listed.flatMap((room) => room.people))], [listed]);
  useRoomUsers(ids);
  const profiles = useEntities(User, ids);
  const rooms = useMemo(() => {
    const people = new Map<string, StoryRoomPerson>();
    ids.forEach((id, index) => {
      const person = profiles[index];
      people.set(id, {
        id,
        name: person?.name?.displayName?.trim() || person?.username?.trim() || '',
        uri: getAvatarUrl(person, oxyServices),
      });
    });
    return withRoomPeople(listed, people);
  }, [ids, listed, oxyServices, profiles]);
  return {
    stories: active ? stories.data : undefined,
    storiesPending: stories.isPending,
    rooms,
    roomsPending: query.isPending,
  };
}
