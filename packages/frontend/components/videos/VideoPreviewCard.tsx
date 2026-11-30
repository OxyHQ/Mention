import type { ReactElement } from 'react';
import { Image } from 'expo-image';
import type { TFunction } from 'i18next';
import { Pressable, Text, View } from 'react-native';
import { getNormalizedUserHandle } from '@oxy.so/core';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { RiVideoLine } from '@oxy.so/bloom/icons/RiVideoLine';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { Link, type Href } from '@/lib/navigation/router';
import { formatDuration } from '@/utils/formatDuration';
import { PosterWithBackdrop } from '@/components/common/MediaBackdrop';
import { videoPublicationDate, videoTitleText, videoViewCount } from './videoMetadata';
import { isPostWarned, postContentWarning } from '@/utils/postWarning';
import type { VideoPreview } from './watchVideo';
import { Avatar as LAvatar, Embed, HStack, RawText, VStack, toElement } from '@oxy.so/bloom-language';

export function VideoPreviewCard({
  video,
  clip = false,
  locale,
  t,
}: {
  video: VideoPreview;
  clip?: boolean;
  locale: string;
  t: TFunction;
}) {
  const { post, mediaIndex, poster, duration, aspectRatio } = video;
  const handle = getNormalizedUserHandle(post.user);
  const author = post.user.name?.displayName || (handle ? `@${handle}` : '');
  const title =
    postContentWarning(post) ||
    videoTitleText(post.content.title) ||
    videoTitleText(post.content.text) ||
    author ||
    t('videos.reel');
  const views = videoViewCount(t, locale, post.engagement.views, true);
  const metadata = clip
    ? views
    : [views, videoPublicationDate(post.metadata.createdAt, locale).relative]
        .filter(Boolean)
        .join(' · ');
  const href: Href = clip
    ? { pathname: '/videos', params: { postId: post.id, mediaIndex: String(mediaIndex) } }
    : { pathname: '/watch/[id]', params: { id: post.id, mediaIndex: String(mediaIndex) } };
  const cardInset = clip ? 'px-[3px] py-1' : 'px-1 py-1';
  const thumbnailSize = clip ? 'aspect-[9/16]' : 'aspect-video';

  return (
    <Link href={href} asChild>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={author && author !== title ? `${title}, ${author}` : title}
        className={`min-w-0 w-full gap-2.5 rounded-2xl hover:bg-muted focus-visible:bg-muted ${cardInset}`}
      >
        <View
          className={`${thumbnailSize} w-full items-center justify-center overflow-hidden rounded-xl bg-muted`}
        >
          {!poster || isPostWarned(post) ? (
            <RiVideoLine size="md" color="currentColor" />
          ) : clip ? (
            <Image source={poster} contentFit="cover" style={{ width: '100%', height: '100%' }} />
          ) : (
            <PosterWithBackdrop uri={poster} boxAspectRatio={16 / 9} aspectRatio={aspectRatio} />
          )}
          {duration !== undefined && !clip && (
            <Text className="absolute bottom-1.5 right-1.5 rounded bg-black/80 px-1.5 py-0.5 text-xs font-semibold text-white">
              {formatDuration(duration)}
            </Text>
          )}
        </View>
        <View className="min-w-0 flex-row gap-2 px-0.5">
          {!clip && (
            toElement(LAvatar(post.user.avatar ?? undefined, { variant: MEDIA_VARIANT_AVATAR }).size('md'))
          )}
          {toElement(VStack(RawText(title).font(!clip ? '16' : '14').leading(!clip ? 'normal' : '20px').weight('semibold').foreground('foreground').lines(2), author && author !== title && !clip ? RawText(author).font('14').leading('20px').foreground('muted').lines(1) : null, metadata ? RawText(metadata).font('xs').leading('16px').foreground('muted').lines(1) : null).frame({ minWidth: 'none' }).flex('1').spacing('xs'))}
        </View>
      </Pressable>
    </Link>
  );
}

export function VideoPreviewGrid({ cards, columns }: { cards: ReactElement[]; columns: number }) {
  return toElement(VStack(Embed(Array.from({ length: Math.ceil(cards.length / columns) }, (_, rowIndex) => {
    const start = rowIndex * columns;
    const row = cards.slice(start, start + columns);
    return toElement(HStack(Embed(row.map((card) => (
      toElement(VStack(Embed(card)).frame({ minWidth: 'none' }).flex('1'), card.key)
    ))), Embed(Array.from({ length: columns - row.length }, (_, index) => (
      toElement(VStack().flex('1'), index)
    )))).spacing('2xs'), row[0].key);
  }))).spacing('xs'));
}

export function VideoPreviewSkeleton({ clip = false }: { clip?: boolean }) {
  return (
    <View className={clip ? 'gap-2 px-[3px] py-1' : 'gap-2 px-1 py-1'}>
      <Skeleton.Box
        width="100%"
        style={{ aspectRatio: clip ? 9 / 16 : 16 / 9 }}
        borderRadius={12}
      />
      <Skeleton.Box width="88%" height={16} borderRadius={6} />
      <Skeleton.Box width="55%" height={12} borderRadius={5} />
    </View>
  );
}
