import { useEffect, useState } from 'react';
import { FlatList, Text, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { StoryViewerEntry, StoryViewersResponse } from '@mention/shared-types/story';
import { Button } from '@oxy.so/bloom/button';
import { useDialogHeader } from '@oxy.so/bloom/dialog';
import { OxyHeartFill } from '@oxy.so/bloom/icons/OxyHeartFill';
import { Loading } from '@oxy.so/bloom/loading';
import { useTheme } from '@oxy.so/bloom/theme';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { ProfileCard, ProfileCardSkeletonList } from '@/components/ProfileCard';
import type { Href } from '@/lib/navigation/router';
import { authenticatedClient } from '@/utils/api';
import { type StoryAction, storyPath, updateStoryItem, validAction } from './storyActionService';

interface Props {
  action: StoryAction;
  onProfile: (href: Href) => void;
}

interface Page {
  rows: StoryViewerEntry[];
  total: number;
  cursors: string[];
  next?: string;
}

/** Seen-by rows live only for this sheet, never in persisted query data. */
export default function StoryViewers({ action, onProfile }: Props) {
  const { viewer, owner, item, signal, client } = action;
  const { t } = useTranslation();
  const theme = useTheme();
  const { height } = useWindowDimensions();
  const [page, setPage] = useState<Page>();
  const [request, setRequest] = useState<{ cursor?: string } | null>({});
  const [failed, setFailed] = useState(false);
  const title = t('stories.seenBy', { count: page?.total ?? item.viewerCount });
  useDialogHeader({ title, largeTitle: false });

  useEffect(() => {
    if (!request || owner !== viewer || !validAction(action)) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort);
    const { cursor } = request;
    async function read() {
      try {
        const { data } = await authenticatedClient.get<StoryViewersResponse>(
          `${storyPath(item.id)}/viewers`,
          { signal: controller.signal, ...(cursor ? { params: { cursor } } : {}) },
        );
        if (controller.signal.aborted || !validAction(action)) return;
        setPage((last) => {
          const rows = last?.rows ?? [];
          const ids = new Set(rows.map((row) => row.user.id));
          const cursors = [...(last?.cursors ?? []), ...(cursor ? [cursor] : [])];
          return {
            rows: rows.concat(
              data.viewers.filter(({ user }) => !ids.has(user.id) && ids.add(user.id)),
            ),
            total: data.total,
            cursors,
            next:
              data.nextCursor && !cursors.includes(data.nextCursor) ? data.nextCursor : undefined,
          };
        });
        updateStoryItem(client, viewer, owner, item.id, (story) => ({
          ...story,
          viewerCount: data.total,
        }));
      } catch {
        if (!controller.signal.aborted && validAction(action)) setFailed(true);
      } finally {
        if (!controller.signal.aborted) setRequest(null);
      }
    }
    void read();
    return () => {
      signal.removeEventListener('abort', abort);
      abort();
    };
  }, [action, request, client, viewer, owner, item.id, signal]);

  if (viewer !== owner || !validAction(action)) return null;
  const more = () => {
    setFailed(false);
    setRequest({ cursor: page?.next });
  };
  return (
    <View style={{ height: Math.min(540, height * 0.62) }}>
      <FlatList
        data={page?.rows ?? []}
        keyExtractor={({ user }) => user.id}
        renderItem={({ item: { user, reaction, liked } }) => {
          const href = profileHrefForUser(user);
          return (
            <ProfileCard
              profile={user}
              onPress={href ? () => onProfile(href) : undefined}
              accessory={
                reaction ? (
                  <Text className="text-xl">{reaction}</Text>
                ) : liked ? (
                  <View accessible accessibilityLabel={t('stories.liked')}>
                    <OxyHeartFill size="lg" fill={theme.colors.error} />
                  </View>
                ) : undefined
              }
            />
          );
        }}
        onEndReached={page?.next && !request && !failed ? more : undefined}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          !page && request ? (
            <ProfileCardSkeletonList count={4} />
          ) : page && !page.next ? (
            <Text className="text-foreground p-4 text-center">
              {t(page.total === 0 ? 'stories.noViewers' : 'search.noResults')}
            </Text>
          ) : undefined
        }
        ListFooterComponent={
          failed ? (
            <View className="p-4 gap-2">
              <Text accessibilityRole="alert" className="text-foreground">
                {t('stories.actionFailed')}
              </Text>
              <Button onPress={more}>{t('common.retry')}</Button>
            </View>
          ) : page && request ? (
            <Loading accessibilityLabel={t('stories.loading')} />
          ) : page?.next ? (
            <Button onPress={more} tone="neutral">
              {t('common.loadMore')}
            </Button>
          ) : undefined
        }
      />
    </View>
  );
}
