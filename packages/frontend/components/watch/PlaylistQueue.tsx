import { useEffect, useMemo } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { Link, useRouter } from '@/lib/navigation/router';
import { videoTitleText } from '@/components/videos/videoMetadata';
import { mayRecommend, usePublishWatchQueue } from '@/components/videos/watchQueue';
import {
  playlistTarget,
  playlistTitle,
  playlistVideos,
  shuffledPlaylist,
  usePlaylist,
} from './playlists';

// The former Watch queue stopped at 200 posts. A detail page can paginate beyond it.
const QUEUE_LIMIT = 200;

type Props = { id: string; list: string; shuffle: boolean; queueKey: string };
export default function PlaylistQueue({ id, list, shuffle, queueKey }: Props) {
  const { user, oxyServices } = useAuth();
  const { t } = useTranslation();
  const router = useRouter();
  const queue = usePlaylist(list);
  const pages = queue.data?.pages;
  const playlist = pages?.[0]?.playlist;
  const { hasNextPage, isFetching, isError, fetchNextPage } = queue;
  const more =
    hasNextPage && (pages?.reduce((n, page) => n + page.items.length, 0) ?? 0) < QUEUE_LIMIT;
  useEffect(() => {
    if (more && !isFetching && !isError) void fetchNextPage();
  }, [more, isFetching, isError, fetchNextPage]);
  const videos = useMemo(
    () => playlistVideos(pages ?? [], oxyServices).slice(0, QUEUE_LIMIT),
    [pages, oxyServices],
  );
  const order = useQuery({
    queryKey: viewerQueryKeys.playlistOrder(user?.id, list),
    queryFn: () =>
      shuffledPlaylist(
        videos.map((video) => video.post.id),
        id,
      ),
    enabled: shuffle && videos.length > 0 && !more && !isError,
    staleTime: Infinity,
  });
  const items = useMemo(() => {
    const byId = new Map(videos.map((video) => [video.post.id, video]));
    const ordered = shuffle ? (order.data ?? []).flatMap((key) => byId.get(key) ?? []) : videos;
    return ordered.map(({ post, poster, mediaIndex }) => ({
      id: post.id,
      mediaIndex,
      title:
        videoTitleText(post.content.title) || videoTitleText(post.content.text) || t('videos.reel'),
      poster,
      auto: mayRecommend(post),
      destination: playlistTarget({ post, mediaIndex }, list, shuffle),
    }));
  }, [videos, order.data, shuffle, list, t]);
  const index = items.findIndex((item) => item.id === id);
  const upcoming = useMemo(() => {
    const next = [];
    if (!isError && index >= 0) {
      for (const item of items.slice(index + 1, index + 5)) {
        if (!item.auto) break;
        next.push(item);
      }
    }
    return next;
  }, [items, index, isError]);
  usePublishWatchQueue(queueKey, user?.id, upcoming);
  if (isError || !playlist || index < 0) return null;
  const before = items[index - 1];
  const after = items[index + 1];
  return (
    <View className="gap-2 rounded-xl bg-muted p-3" testID="watch-playlist">
      <Link href={{ pathname: '/playlist/[id]', params: { id: list } }} asChild>
        <Text accessibilityRole="link" className="text-base font-semibold text-foreground">
          {playlistTitle(t, playlist)} · {index + 1} / {items.length}
        </Text>
      </Link>
      <View className="flex-row flex-wrap gap-2">
        {before && (
          <Button appearance="subtle" size="sm" onPress={() => router.push(before.destination)}>
            {t('videos.previous')}
          </Button>
        )}
        {after && (
          <Button appearance="subtle" size="sm" onPress={() => router.push(after.destination)}>
            {t('videos.next')}
          </Button>
        )}
      </View>
    </View>
  );
}
