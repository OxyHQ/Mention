import { EmptyState } from '@/components/common/EmptyState';
import { useEffect } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { create } from 'zustand';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { RiVideoLine } from '@oxy.so/bloom/icons/RiVideoLine';
import { formatDuration } from '@/utils/formatDuration';
import { PosterWithBackdrop } from '@/components/common/MediaBackdrop';
import { Link } from '@/lib/navigation/router';
import { feedService } from '@/services/feedService';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { watchVideo, type WatchPost } from './watchVideo';
import { videoPublicationDate, videoTitleText, videoViewCount } from './videoMetadata';
import { isPostWarned, postContentWarning } from '@/utils/postWarning';
import { Button as LButton, Embed, HStack, RawText, Text as LText, VStack, toElement } from '@oxy.so/bloom-language';

const useActiveVideo = create<{ post?: WatchPost }>(() => ({}));

export function usePublishVideoSuggestions(post: WatchPost | null | undefined, enabled: boolean) {
  useEffect(() => {
    if (!enabled || !post) return;
    useActiveVideo.setState({ post });
    return () => {
      if (useActiveVideo.getState().post === post) useActiveVideo.setState({ post: undefined });
    };
  }, [post, enabled]);
}

function readHashtags(post?: WatchPost) {
  return (post?.content.text ?? '').toLowerCase().match(/#[\p{L}\p{N}_]+/gu) ?? [];
}

export function VideoSuggestions() {
  const post = useActiveVideo((state) => state.post);
  return (
    <ScrollView testID="video-suggestions" className="max-h-[100dvh]">
      <VideoRecommendations current={post} />
    </ScrollView>
  );
}

export function VideoRecommendations({
  current,
  columns,
}: {
  current?: WatchPost;
  columns?: 2 | 3;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const { oxyServices, user, isAuthResolved } = useAuth();
  const feed = useQuery({
    queryKey: viewerQueryKeys.videoSuggestions(user?.id, i18n.resolvedLanguage),
    enabled: isAuthResolved && Boolean(current),
    queryFn: ({ signal }) =>
      feedService.getMtnFeed('videos', { limit: 16, orientation: 'landscape', signal }),
    staleTime: 60_000,
  });
  const activeTags = new Set(readHashtags(current));
  const suggestions = (feed.data?.items ?? [])
    .flatMap((post) => {
      if (post.id === current?.id) return [];
      const video = watchVideo(post, oxyServices);
      if (!video) return [];
      const relatedness =
        Number(Boolean(current?.user.id) && post.user.id === current?.user.id) +
        Number(readHashtags(post).some((tag) => activeTags.has(tag)));
      return [{ ...video, relatedness }];
    })
    .sort((a, b) => b.relatedness - a.relatedness);

  const cards = suggestions.map(({ post, mediaIndex, poster, duration, aspectRatio }) => {
    const handle = getNormalizedUserHandle(post.user);
    const author = post.user.name?.displayName || (handle ? `@${handle}` : '');
    const title =
      postContentWarning(post) ||
      videoTitleText(post.content.title) ||
      videoTitleText(post.content.text) ||
      author ||
      t('videos.reel', { defaultValue: 'Video' });
    const metadata = columns
      ? [
          videoViewCount(t, locale, post.engagement.views, true),
          videoPublicationDate(post.metadata.createdAt, locale).relative,
        ]
          .filter(Boolean)
          .join(' · ')
      : '';
    return (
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
              ? 'min-w-0 flex-1 gap-2 rounded-xl p-[3px] hover:bg-muted focus-visible:bg-muted'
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
          {toElement(VStack(RawText(title).font('14').leading('20px').weight('semibold').foreground('foreground').lines(2), author && author !== title ? RawText(author).font('xs').leading('16px').foreground('muted').lines(1) : null, metadata ? RawText(metadata).font('xs').leading('16px').foreground('muted').lines(1) : null).frame({ minWidth: 'none' }).spacing('xs').when(Boolean(columns), (v) => v.padding('horizontal', 'xs')).when(!columns, (v) => v.flex('1')))}
        </Pressable>
      </Link>
    );
  });
  return toElement(VStack(RawText(t('videos.suggestions', { defaultValue: 'Suggested videos' })).padding('bottom', 'sm').font('16').leading('normal').weight('bold').foreground('foreground').role('header'), Embed(feed.isError ? (
    toElement(LButton(LText(t('common.retry'))).style('subtle').onPress(() => void feed.refetch()))
  ) : !feed.isPending && !suggestions.length ? (
    <EmptyState
      compact
      illustration="media"
      title={t('videos.noSuggestions', {
        defaultValue: 'No horizontal videos to suggest yet.',
      })}
    />
  ) : null), VStack(Embed(columns
    ? Array.from({ length: Math.ceil(cards.length / columns) }, (_, rowIndex) => {
        const start = rowIndex * columns;
        const row = cards.slice(start, start + columns);
        return toElement(HStack(Embed(row), Embed(Array.from({ length: columns - row.length }, (_, index) => (
          toElement(VStack().flex('1'), index)
        )))).spacing('2xs'), row[0].key);
      })
    : cards)).spacing('xs')).spacing('sm').when(Boolean(columns), (v) => v.padding('top', 'xs')).when(!columns, (v) => v.padding('horizontal', '14').padding('bottom', 'lg').padding('top', 'lg')).testID(columns ? 'watch-video-recommendations' : undefined));
}
