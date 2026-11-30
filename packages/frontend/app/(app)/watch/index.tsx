import { EmptyState } from '@/components/common/EmptyState';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import { ChipRow } from '@oxy.so/bloom/chip';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { SEO } from '@/components/SEO';
import { ClipsIcon } from '@/components/videos/ClipsIcon';
import {
  VideoPreviewCard,
  VideoPreviewGrid,
  VideoPreviewSkeleton,
} from '@/components/videos/VideoPreviewCard';
import { portraitVideo, watchVideo } from '@/components/videos/watchVideo';
import { useRouter } from '@/lib/navigation/router';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { feedService } from '@/services/feedService';
import { Button as LButton, Embed, Group, HStack, Header, RawText, ScrollView as LScrollView, Text as LText, VStack, toElement } from '@oxy.so/bloom-language';
import { Chip as LChip } from '@oxy.so/bloom-language/containers';
import { screen } from '@oxy.so/bloom-language/router';

const WATCH_INSET = 16;

type WatchFilter = 'all' | 'videos' | 'clips';

const FILTER_KEYS = {
  all: 'videos.browseAll',
  videos: 'sidebar.videos',
  clips: 'videos.clips',
} as const;

export default screen(function WatchHomeRoute() {
  const { t, i18n } = useTranslation();
  const { user, oxyServices, isAuthResolved } = useAuth();
  const router = useRouter();
  const locale = i18n.resolvedLanguage || i18n.language;
  const [filter, setFilter] = useState<WatchFilter>('all');
  const [columns, setColumns] = useState(1);
  const videos = useInfiniteQuery({
    queryKey: viewerQueryKeys.watchCatalog(user?.id, locale),
    queryFn: ({ pageParam, signal }) =>
      feedService.getMtnFeed('videos', {
        cursor: pageParam,
        limit: 24,
        orientation: 'landscape',
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ hasMore, nextCursor }, _pages, _currentCursor, cursors) =>
      hasMore && nextCursor && !cursors.includes(nextCursor) ? nextCursor : undefined,
    enabled: isAuthResolved && filter !== 'clips',
    staleTime: 60_000,
  });
  const clips = useQuery({
    queryKey: viewerQueryKeys.watchClips(user?.id, locale),
    queryFn: ({ signal }) => feedService.getMtnFeed('videos', { limit: 32, signal }),
    enabled: isAuthResolved && filter !== 'videos',
    staleTime: 60_000,
  });
  const canLoadMore =
    filter !== 'clips' && videos.hasNextPage && !videos.isFetching && !videos.isError;
  const loadMore = () => void videos.fetchNextPage({ cancelRefetch: false });
  const loadingVideos = videos.isPending || videos.isFetchingNextPage;
  const openClips = () => router.push('/videos');

  const seen = new Set<string>();
  const cards = (videos.data?.pages ?? []).flatMap((page) =>
    page.items.flatMap((post) => {
      if (seen.has(post.id)) return [];
      seen.add(post.id);
      const video = watchVideo(post, oxyServices);
      return video ? [<VideoPreviewCard key={post.id} video={video} locale={locale} t={t} />] : [];
    }),
  );

  const clipPreviews = (clips.data?.items ?? [])
    .flatMap((post) => portraitVideo(post, oxyServices) ?? [])
    .slice(0, 8);
  const hasShelf = clipPreviews.length > 0 && filter !== 'videos';
  const featuredCount = filter === 'all' && hasShelf ? columns : 0;

  return Group(Embed(<SEO title={t('videos.browse')} robots="index,follow" />), LScrollView(VStack(Embed(<ChipRow contentInset={WATCH_INSET} accessibilityLabel={t('search.filters.label')}>
    {(Object.keys(FILTER_KEYS) as WatchFilter[]).map((option) => (
      toElement(LChip(LText(t(FILTER_KEYS[option]))).style('subtle').selected(filter === option).onPress(() => setFilter(option)), option)
    ))}
  </ChipRow>), Embed(featuredCount > 0 && (
    <View style={styles.gridInset}>
      <VideoPreviewGrid cards={cards.slice(0, featuredCount)} columns={columns} />
    </View>
  )), Embed(hasShelf ? (
    toElement(VStack(Embed(<View className="flex-row items-center justify-between gap-3" style={styles.inset}>
      {toElement(HStack(Embed(<ClipsIcon size="lg" className="text-primary" />), RawText(t('videos.clips')).font('18').leading('28px').weight('bold').foreground('foreground').role('header')).align('center').spacing('sm'))}
      {toElement(LButton(LText(t('videos.openClips'))).size('sm').style('subtle').onPress(openClips))}
    </View>), Embed(<ScrollView
      testID="watch-clips-track"
      horizontal
      accessibilityLabel={t('videos.clips')}
      className="w-full min-w-0"
      contentContainerStyle={styles.clipTrack}
    >
      {clipPreviews.map((video) => (
        <View key={video.post.id} className="w-[138px] sm:w-[164px]">
          <VideoPreviewCard video={video} clip locale={locale} t={t} />
        </View>
      ))}
    </ScrollView>)).spacing('sm').testID('watch-clips'))
  ) : filter === 'clips' && clips.isPending ? (
    <Skeleton.Region
      testID="watch-clips-skeleton"
      style={[{ flexDirection: 'row', overflow: 'hidden' }, styles.clipTrack]}
    >
      {[0, 1, 2, 3].map((key) => (
        <View key={key} className="w-[138px] sm:w-[164px]">
          <VideoPreviewSkeleton clip />
        </View>
      ))}
    </Skeleton.Region>
  ) : filter === 'clips' ? (
    <EmptyState
      illustration={clips.isError ? 'unavailable' : 'media'}
      title={t(clips.isError ? 'videos.load_failed' : 'videos.no_video_posts_yet')}
      action={
        clips.isError
          ? { label: t('common.retry'), onPress: () => void clips.refetch() }
          : { label: t('videos.openClips'), onPress: openClips }
      }
    />
  ) : null), Embed(filter !== 'clips' && (
    <View className="gap-4" style={styles.gridInset}>
      {cards.length > featuredCount && (
        <VideoPreviewGrid cards={cards.slice(featuredCount)} columns={columns} />
      )}
      {loadingVideos ? (
        <Skeleton.Region testID="watch-catalog-skeleton">
          <VideoPreviewGrid
            columns={columns}
            cards={Array.from(
              { length: columns * (videos.isFetchingNextPage ? 1 : 2) },
              (_, key) => <VideoPreviewSkeleton key={key} />,
            )}
          />
        </Skeleton.Region>
      ) : (
        cards.length === 0 && (
          <EmptyState
            illustration={videos.isError ? 'unavailable' : 'media'}
            title={t(videos.isError ? 'videos.load_failed' : 'videos.no_video_posts_yet')}
          />
        )
      )}
      {videos.isError && (
        toElement(VStack(LButton(LText(t('common.retry'))).size('sm').style('outline').disabled(videos.isFetching).onPress(videos.isFetchNextPageError ? loadMore : () => void videos.refetch())).align('center'))
      )}
    </View>
  ))).padding('bottom', '3xl').padding('top', 'md').frame({ minWidth: 'none' }).spacing('lg').onLayout(({
    nativeEvent: {
      layout: { width },
    },
  }) => {
    const available = width - WATCH_INSET * 2;
    setColumns(available >= 1120 ? 4 : available >= 720 ? 3 : available >= 460 ? 2 : 1);
  })).onEndReached(canLoadMore ? loadMore : undefined, 0.6)).screenScroll('auto').testID('watch-home-screen').header(Header(t('sidebar.videos')).onBack(() => (router.canGoBack() ? router.back() : router.replace('/'))).toolbar(LButton(LText(t('videos.upload'))).size('sm').onPress(() => router.push('/video-upload'))).inPage());
});

const styles = StyleSheet.create({
  inset: { paddingHorizontal: WATCH_INSET },
  gridInset: { paddingHorizontal: WATCH_INSET - 4 },
  clipTrack: { gap: 4, paddingHorizontal: WATCH_INSET - 3 },
});
