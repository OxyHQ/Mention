import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { StoryTrayUser } from '@mention/shared-types/story';
import { StoriesRow, type StoryEntry } from '@oxy.so/bloom/chat-list';
import { useScreenVisible } from '@oxy.so/bloom/screen';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { useCanPost } from '@/hooks/useCanPost';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { storyCreation } from './storyCreation';
import { readStoryTray, storyReceipts } from './storyService';
import {
  storySchedule,
  firstStory,
  markSeen,
  storyName,
  storyPosition,
  type StoryCursor,
} from './tray';

const StoryDialog = lazy(() => import('./StoryDialog'));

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
  const { t } = useTranslation();
  const { user, canUsePrivateApi } = useAuth();
  const canPost = useCanPost();
  const client = useQueryClient();
  const visible = useScreenVisible();
  const live = useSyncExternalStore(subscribeAccount, currentAccountId, () => null);
  const active = visible && viewer === live;
  const [selected, select] = useState<StoryCursor | null>(null);
  const query = useQuery({
    queryKey: viewerQueryKeys.storyTray(viewer),
    enabled: active,
    queryFn: ({ signal }) => readStoryTray(viewer, signal),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
  });

  const receipts = useRef<ReturnType<typeof storyReceipts> | null>(null);
  useEffect(() => {
    if (live !== viewer) return;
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
  }, [client, viewer, live]);

  const schedule = useMemo(
    () => storySchedule(active ? query.data : undefined),
    [active, query.data],
  );
  const { users } = useSyncExternalStore(schedule.subscribe, schedule.read, schedule.read);

  if (!active) return null;
  if (query.isPending) {
    return (
      <Skeleton.Region
        label={t('stories.loading')}
        style={{ flexDirection: 'row', gap: 12, padding: 16, overflow: 'hidden' }}
      >
        {[1, 2, 3, 4, 5, 6, 7].map((k) => (
          <Skeleton.Circle key={k} size={72} />
        ))}
      </Skeleton.Region>
    );
  }
  const add =
    storyCreation && canPost && canUsePrivateApi && viewer === user?.id
      ? () => storyCreation.open(viewer)
      : undefined;
  if (!users.length && !add) return null;

  const own = users.find((entry) => entry.isOwn);
  const position = storyPosition(users, selected);
  const open = (id: string) => select(firstStory(users.find((user) => user.user.id === id)));

  return (
    <>
      <StoriesRow
        size="xl"
        seenLast={false}
        testID="home-stories"
        accessibilityLabel={t('stories.tray')}
        stories={users.filter((entry) => !entry.isOwn).map(ring)}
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
            select={select}
            onSeen={(item) => {
              if (!position.group.isOwn && !item.seen && item.id === selected?.item) {
                receipts.current?.add(item.id);
              }
            }}
          />
        </Suspense>
      )}
    </>
  );
}
