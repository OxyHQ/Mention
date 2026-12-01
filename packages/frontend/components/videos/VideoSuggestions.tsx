import { EmptyState } from '@/components/common/EmptyState.bloom';
import { useEffect, type ReactElement } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { create } from 'zustand';
import { RiVideoLine } from '@oxy.so/bloom/icons/RiVideoLine';
import { Button } from '@oxy.so/bloom/button';
import { useDebouncedValue } from '@oxy.so/bloom/hooks';
import { formatDuration } from '@/utils/formatDuration';
import { PosterWithBackdrop } from '@/components/common/MediaBackdrop';
import { Link } from '@/lib/navigation/router';
import { feedService } from '@/services/feedService';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { watchVideo } from './watchVideo';
import { videoCardText, videoPublicationDate, videoViewCount } from './videoMetadata';
import { isPostWarned } from '@/utils/postWarning';
import { toElement } from '@oxy.so/bloom-language/core';
import { VideoPreviewGrid } from './VideoPreviewCard';

const useActiveVideo = create<{ postId?: string }>(() => ({}));
const CLIP_SUGGESTION_DELAY_MS = 300;

export function usePublishVideoSuggestions(postId: string | undefined, enabled: boolean) {
  useEffect(() => {
    if (!enabled || !postId) return;
    useActiveVideo.setState({ postId });
    return () => {
      if (useActiveVideo.getState().postId === postId)
        useActiveVideo.setState({ postId: undefined });
    };
  }, [postId, enabled]);
}

export function VideoSuggestions() {
  const postId = useActiveVideo((state) => state.postId);
  const settledPostId = useDebouncedValue(postId, CLIP_SUGGESTION_DELAY_MS);
  return (
    <ScrollView testID="video-suggestions" className="max-h-[100dvh]">
      <VideoRecommendations postId={postId === settledPostId ? postId : undefined} />
    </ScrollView>
  );
}

export function VideoRecommendations({
  postId,
  columns,
  active = true,
}: {
  postId?: string;
  columns?: 2 | 3;
  active?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const { oxyServices, user, isAuthResolved } = useAuth();
  const feed = useQuery({
    queryKey: viewerQueryKeys.videoSuggestions(user?.id, postId, locale),
    enabled: active && isAuthResolved && Boolean(postId),
    queryFn: ({ signal }) =>
      feedService.getMtnFeed('videos', {
        limit: 16,
        orientation: 'landscape',
        relatedTo: postId,
        signal,
      }),
    staleTime: 60_000,
  });
  const cards: ReactElement[] = [];
  for (const post of feed.data?.items ?? []) {
    if (post.id === postId) continue;
    const video = watchVideo(post, oxyServices);
    if (!video) continue;
    const { mediaIndex, poster, duration, aspectRatio } = video;
    const { title, author } = videoCardText(post, t);
    const metadata = columns
      ? [
          videoViewCount(t, locale, post.engagement.views, true),
          videoPublicationDate(post.metadata.createdAt, locale).relative,
        ]
          .filter(Boolean)
          .join(' · ')
      : '';
    cards.push(
      <Link
        key={post.id}
        href={{
          pathname: '/watch/[id]',
          params: { id: post.id, mediaIndex: String(mediaIndex) },
        }}
        asChild
      >
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={author && author !== title ? `${title}, ${author}` : title}
          className={
            columns
              ? 'min-w-0 w-full gap-2 rounded-xl p-[3px] hover:bg-muted focus-visible:bg-muted'
              : 'flex-row items-start gap-3 rounded-xl p-2 hover:bg-muted focus-visible:bg-muted'
          }
        >
          <View
            className={`aspect-video ${columns ? 'w-full' : 'w-[124px]'} items-center justify-center overflow-hidden rounded-lg bg-muted`}
          >
            {poster && !isPostWarned(post) ? (
              <PosterWithBackdrop uri={poster} boxAspectRatio={16 / 9} aspectRatio={aspectRatio} />
            ) : (
              <RiVideoLine size="md" color="currentColor" />
            )}
            {duration !== undefined && (
              <Text className="absolute bottom-1 right-1 rounded bg-black/80 px-1 text-xs font-semibold text-white">
                {formatDuration(duration)}
              </Text>
            )}
          </View>
          <View className={columns ? 'min-w-0 gap-1 px-1' : 'min-w-0 flex-1 gap-1'}>
            <Text numberOfLines={2} className="text-sm font-semibold text-foreground">
              {title}
            </Text>
            {author && author !== title ? (
              <Text numberOfLines={1} className="text-xs text-muted-foreground">
                {author}
              </Text>
            ) : null}
            {metadata ? (
              <Text numberOfLines={1} className="text-xs text-muted-foreground">
                {metadata}
              </Text>
            ) : null}
          </View>
        </Pressable>
      </Link>,
    );
  }
  return (
    <View
      testID={columns ? 'watch-video-recommendations' : undefined}
      className={columns ? 'gap-2 pt-1' : 'gap-2 px-[14px] pb-4 pt-4'}
    >
      <Text accessibilityRole="header" className="pb-2 text-base font-bold text-foreground">
        {t('videos.suggestions', { defaultValue: 'Suggested videos' })}
      </Text>
      {feed.isError ? (
        <Button appearance="subtle" onPress={() => void feed.refetch()}>
          {t('common.retry')}
        </Button>
      ) : !feed.isPending && !cards.length ? (
        toElement(
          EmptyState({
            compact: true,
            illustration: 'media',
            title: t('videos.noSuggestions', {
              defaultValue: 'No horizontal videos to suggest yet.',
            }),
          }),
        )
      ) : null}
      {columns ? (
        <VideoPreviewGrid cards={cards} columns={columns} />
      ) : (
        <View className="gap-1">{cards}</View>
      )}
    </View>
  );
}
