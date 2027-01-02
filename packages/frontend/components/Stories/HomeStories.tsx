import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import { useQueryClient } from '@tanstack/react-query';
import type { StoryTrayUser } from '@mention/shared-types/story';
import { StoryCollection } from '@oxy.so/bloom/chat-indicators';
import { StoriesRow, type StoryEntry, type StoryRoom } from '@oxy.so/bloom/chat-list';
import { useScreenVisible } from '@oxy.so/bloom/screen';
import { useLiveRoom } from '@/context/LiveRoomContext';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { useCanPost } from '@/hooks/useCanPost';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { LIVE_INDICATOR_COLOR, LIVE_INDICATOR_FOREGROUND_COLOR } from '@/styles/colors';
import { useHomeStories } from './useHomeStories';
import { storyCreation } from './storyCreation';
import { storyReceipts } from './storyService';
import {
  storySchedule,
  firstStory,
  markSeen,
  storyName,
  adjacentStories,
  storyPosition,
  type StoryCursor,
} from './tray';

const StoryDialog = lazy(() => import('./StoryDialog'));
const ROOM_COLORS = { fill: LIVE_INDICATOR_COLOR, ink: LIVE_INDICATOR_FOREGROUND_COLOR };

function ring(group: StoryTrayUser): StoryEntry {
  return {
    id: group.user.id,
    name: storyName(group),
    avatar: group.user.avatar ?? undefined,
    state: group.allSeen ? 'seen' : group.closeFriends ? 'closeFriends' : 'unseen',
  };
}

/** Mounted in the scrolling header of Home's active feed, only for a signed-in reader. */
export default function HomeStories({ viewer }: { viewer: string }) {
  const { user, canUsePrivateApi, isAuthResolved, isPrivateApiPending } = useAuth();
  const live = useSyncExternalStore(subscribeAccount, currentAccountId, () => null);
  if (
    !viewer ||
    !isAuthResolved ||
    isPrivateApiPending ||
    !canUsePrivateApi ||
    viewer !== user?.id ||
    viewer !== live
  )
    return null;
  // A reader change also drops any open viewer and the old reader's receipts.
  return <ReaderStories key={viewer} viewer={viewer} />;
}

function ReaderStories({ viewer }: { viewer: string }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const canPost = useCanPost();
  const client = useQueryClient();
  const active = useScreenVisible();
  const { joinLiveRoom } = useLiveRoom();
  const { stories, storiesPending, rooms, roomsPending } = useHomeStories(viewer, active);
  const [selected, select] = useState<StoryCursor | null>(null);

  const receipts = useRef<ReturnType<typeof storyReceipts> | null>(null);
  useEffect(() => {
    const sink = storyReceipts(viewer, (ids) => {
      client.setQueryData<StoryTrayUser[]>(viewerQueryKeys.storyTray(viewer), (users) =>
        users ? markSeen(users, ids) : users,
      );
    });
    receipts.current = sink;
    return () => {
      sink.stop();
      receipts.current = null;
    };
  }, [client, viewer]);

  const schedule = useMemo(() => storySchedule(stories), [stories]);
  const { users } = useSyncExternalStore(schedule.subscribe, schedule.read, schedule.read);

  if (!active) return null;
  const add =
    storyCreation && canPost
      ? () => {
          if (currentAccountId() === viewer) storyCreation.open(viewer);
        }
      : undefined;
  const empty = !users.length && !rooms.length && !add;
  if (storiesPending || (empty && roomsPending)) {
    return (
      <StoriesRow
        size="xl"
        stories={[]}
        loading
        accessibilityLabel={t('stories.loading')}
        testID="home-stories-loading"
      />
    );
  }
  if (empty) return null;

  const own = users.find((entry) => entry.isOwn);
  const position = storyPosition(users, selected);
  const open = (id: string) => select(firstStory(users.find((user) => user.user.id === id)));
  function join(id: string) {
    if (currentAccountId() === viewer && rooms.some((room) => room.id === id)) joinLiveRoom(id);
  }
  function roomLabel(room: StoryRoom) {
    const name = room.title || room.people.find((person) => person.name)?.name || t('agora.room');
    return t('stories.liveRoomLabel', { name, count: room.count });
  }

  return (
    <StoryCollection activeId={position?.group.user.id}>
      <StoriesRow
        size="xl"
        seenLast={false}
        testID="home-stories"
        accessibilityLabel={t('stories.tray')}
        stories={users.filter((entry) => !entry.isOwn).map(ring)}
        rooms={rooms}
        roomColors={ROOM_COLORS}
        roomLabel={roomLabel}
        onRoomPress={join}
        own={
          own
            ? { ...ring(own), canAdd: Boolean(add) }
            : {
                name: user?.name?.displayName ?? user?.username,
                avatar: user?.avatar ?? undefined,
                state: 'none',
                canAdd: Boolean(add),
              }
        }
        onOwnPress={own ? () => open(own.user.id) : add}
        onOwnAddPress={own ? add : undefined}
        onStoryPress={open}
      />
      {position && (
        <Suspense fallback={null}>
          <StoryDialog
            position={position}
            {...adjacentStories(users, position.group)}
            select={select}
            onSeen={(item) => {
              if (!position.group.isOwn && !item.seen && item.id === selected?.item) {
                receipts.current?.add(item.id);
              }
            }}
          />
        </Suspense>
      )}
    </StoryCollection>
  );
}
