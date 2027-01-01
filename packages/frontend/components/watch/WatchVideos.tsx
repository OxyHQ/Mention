import { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { Chip, ChipRow } from '@oxy.so/bloom/chip';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import {
  VideoPreviewCard,
  VideoPreviewGrid,
  VideoPreviewSkeleton,
} from '@/components/videos/VideoPreviewCard';
import { previewSlots } from '@/components/videos/VideoPreviewGrid';
import { watchVideo, portraitVideo, type VideoPreview } from '@/components/videos/watchVideo';
import { useIsFocused, useRouter } from '@/lib/navigation/router';
import { publicQueryKeys, viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { feedService } from '@/services/feedService';
import { topicService } from '@/services/topicService';
import { FilmCard } from './FilmArt';
import { WatchShelf } from './WatchShelf';
import { readHistory } from './watchData';
import type { BrowseTab } from './watchRoutes';

type ShelfProps = { inset: number; wide: boolean };

export function ResumeShelf({ inset, wide }: ShelfProps) {
  const { user, oxyServices, isAuthResolved, canUsePrivateApi } = useAuth();
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const focused = useIsFocused();
  const history = useQuery({
    queryKey: viewerQueryKeys.watchHistory(user?.id, locale),
    queryFn: ({ signal }) => readHistory(signal),
    enabled: focused && isAuthResolved && canUsePrivateApi && !!user?.id,
    staleTime: 0,
  });
  if (!user?.id || !isAuthResolved || !canUsePrivateApi) return null;
  return (
    <WatchShelf title={t('watch.home.continue')} inset={inset} width={wide ? 280 : 240}>
      {(history.data || []).flatMap((item) => {
        const key = `${item.postId}:${item.mediaIndex}`;
        if (item.film)
          return [
            <FilmCard
              key={key}
              film={item.film}
              position={item.position}
              duration={item.duration}
              seed={user.id}
            />,
          ];
        const video = item.post && watchVideo(item.post, oxyServices, item.mediaIndex);
        return video
          ? [
              <VideoPreviewCard
                key={key}
                video={video}
                locale={locale}
                t={t}
                position={item.position}
                durationSeconds={item.duration}
              />,
            ]
          : [];
      })}
    </WatchShelf>
  );
}

export function WatchVideoShelves({ inset, wide }: ShelfProps) {
  const { user, oxyServices, isAuthResolved, canUsePrivateApi } = useAuth();
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const router = useRouter();
  const clips = useQuery({
    queryKey: viewerQueryKeys.watchClips(user?.id, locale),
    queryFn: ({ signal }) => feedService.getMtnFeed('videos', { limit: 32, signal }),
    enabled: isAuthResolved,
    staleTime: 60000,
  });
  const following = useQuery({
    queryKey: viewerQueryKeys.watchFollowing(user?.id, locale),
    queryFn: ({ signal }) => feedService.getMtnFeed('following_videos', { limit: 16, signal }),
    enabled: isAuthResolved && canUsePrivateApi && !!user?.id,
    staleTime: 60000,
  });
  const clipPreviews = (clips.data?.items ?? [])
    .flatMap((post) => portraitVideo(post, oxyServices) ?? [])
    .slice(0, 8);
  const followed = (following.data?.items ?? []).flatMap(
    (post) => watchVideo(post, oxyServices) ?? [],
  );
  return (
    <>
      <WatchShelf
        title={t('watch.tabs.clips')}
        inset={inset}
        width={wide ? 164 : 138}
        action={
          <Button size="sm" appearance="plain" onPress={() => router.push('/watch/clips')}>
            {t('videos.openClips')}
          </Button>
        }
      >
        {clipPreviews.map((video) => (
          <VideoPreviewCard key={video.post.id} clip video={video} locale={locale} t={t} />
        ))}
      </WatchShelf>
      {!!user?.id && isAuthResolved && canUsePrivateApi && (
        <WatchShelf title={t('videos.tabs.following')} inset={inset} width={wide ? 280 : 240}>
          {followed.map((video) => (
            <VideoPreviewCard key={video.post.id} video={video} locale={locale} t={t} />
          ))}
        </WatchShelf>
      )}
    </>
  );
}

export function useWatchVideos(tab: BrowseTab, columns: number) {
  const { i18n } = useTranslation();
  const { user, oxyServices, isAuthResolved } = useAuth();
  const locale = i18n.resolvedLanguage || i18n.language;
  const [topic, setTopic] = useState('');
  const enabled = tab === 'all' || tab === 'videos';
  const query = useInfiniteQuery({
    queryKey: viewerQueryKeys.watchVideos(user?.id, locale, topic),
    queryFn: async ({ pageParam, signal }) => {
      const page = await feedService.getMtnFeed(topic ? `topic|${topic}` : 'videos', {
        cursor: pageParam,
        limit: 24,
        orientation: 'landscape',
        signal,
      });
      // Build previews once per network page, without resolving media and
      // poster URLs for the entire grid on every subsequent scroll.
      const items = page.items
        .map((post) => watchVideo(post, oxyServices))
        .filter((video) => video !== null);
      return { items, hasMore: page.hasMore, nextCursor: page.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ hasMore, nextCursor }, _pages, _current, cursors) =>
      user?.id && hasMore && nextCursor && !cursors.includes(nextCursor) ? nextCursor : undefined,
    enabled: enabled && isAuthResolved,
    staleTime: 60000,
  });
  const { items, skipped } = useMemo(() => {
    const seen = new Set<string>();
    const items: VideoPreview[] = [];
    let skipped = 0;
    for (const page of query.data?.pages ?? []) {
      const before = items.length;
      for (const video of page.items) {
        if (seen.has(video.post.id)) continue;
        seen.add(video.post.id);
        items.push(video);
      }
      skipped = items.length === before ? skipped + 1 : 0;
    }
    return { items, skipped };
  }, [query.data]);
  const canLoad = enabled && !!user?.id && query.hasNextPage && !query.isFetching && !query.isError;
  const manual = skipped >= 5;
  const { fetchNextPage } = query;
  // A sparse topic may give us several pages of clips before the first wide video.
  // Four extra reads is the limit before the reader chooses whether to continue.
  const advance =
    canLoad &&
    !manual &&
    (skipped > 0 || (!!topic && items.length < columns && (query.data?.pages.length ?? 0) < 5));
  const advanceCursor = advance ? query.data?.pages.at(-1)?.nextCursor : undefined;
  useEffect(() => {
    if (advanceCursor) void fetchNextPage({ cancelRefetch: false });
  }, [advanceCursor, fetchNextPage]);
  const loadMore = () => void fetchNextPage({ cancelRefetch: false });
  return {
    enabled,
    columns,
    locale,
    topic,
    setTopic,
    query,
    items,
    loadMore,
    manual: manual && canLoad,
    onEndReached: canLoad && !manual && !advance ? loadMore : undefined,
  };
}

export function WatchVideoGrid({
  videos,
  inset,
  showTopics,
}: {
  videos: ReturnType<typeof useWatchVideos>;
  inset: number;
  showTopics: boolean;
}) {
  const { t } = useTranslation();
  const { query, columns, items, locale, topic, setTopic, loadMore, manual } = videos;
  const topics = useQuery({
    queryKey: publicQueryKeys.topicCatalogue(''),
    queryFn: () => topicService.getCategories(),
    enabled: showTopics,
    staleTime: 300000,
  });
  return (
    <>
      {showTopics && !!topics.data?.length && (
        <ChipRow contentInset={inset} accessibilityLabel={t('search.filters.label')}>
          <Chip variant="subtle" selected={!topic} onPress={() => setTopic('')}>
            {t('videos.browseAll')}
          </Chip>
          {topics.data.map((item) => (
            <Chip
              key={item.slug}
              variant="subtle"
              selected={topic === item.slug}
              onPress={() => setTopic(item.slug)}
            >
              {item.translations?.[locale]?.displayName || item.displayName || item.slug}
            </Chip>
          ))}
        </ChipRow>
      )}
      <View className="gap-4" style={{ paddingHorizontal: inset - 4 }}>
        {!!items.length && (
          <VideoPreviewGrid
            columns={columns}
            cards={items.map((video) => (
              <VideoPreviewCard key={video.post.id} video={video} locale={locale} t={t} />
            ))}
          />
        )}
        {query.isPending || query.isFetchingNextPage ? (
          <Skeleton.Region testID="watch-catalog-skeleton">
            <VideoPreviewGrid
              columns={columns}
              cards={previewSlots(columns * (query.isFetchingNextPage ? 1 : 2)).map((slot) => (
                <VideoPreviewSkeleton key={slot} />
              ))}
            />
          </Skeleton.Region>
        ) : (
          !items.length &&
          !manual && (
            <Text className="py-2 text-muted-foreground">
              {t(query.isError ? 'videos.load_failed' : 'videos.no_video_posts_yet')}
            </Text>
          )
        )}
        {(manual || query.isError) && (
          <View className="items-center">
            <Button
              appearance="outline"
              disabled={query.isFetching}
              onPress={manual || query.isFetchNextPageError ? loadMore : () => void query.refetch()}
            >
              {t(manual ? 'common.loadMore' : 'common.retry')}
            </Button>
          </View>
        )}
      </View>
    </>
  );
}
