import { Image } from 'expo-image';
import type { TFunction } from 'i18next';
import { Text, View } from 'react-native';
import { getNormalizedUserHandle } from '@oxy.so/core';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { Avatar } from '@oxy.so/bloom/avatar';
import { OxyVideo } from '@oxy.so/bloom/icons/OxyVideo';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { Link, type Href } from '@/lib/navigation/router';
import { LinkSurface } from '@/components/common/LinkSurface';
import { formatDuration } from '@/utils/formatDuration';
import { boostDisclosure } from '@/components/Post/Boost/boostBalance';
import { VideoMetadataRow } from './VideoMetadataRow';
import { videoPublicationDate, videoTitleText, videoViewCount } from './videoMetadata';
import { isVideoWarned, videoContentWarning } from './videoWarning';
import type { VideoPreview } from './watchVideo';
import { useVideoPreview } from '@oxy.so/bloom/video-playback';
import { CardPreview, PreviewSoundButton } from './CardPreview';
import { ViewerResumeBar } from './ViewerResumeBar';
import { watchTarget } from '@/components/watch/watchRoutes';
import { clipTarget } from '@/lib/clipsDestination';

export { VideoPreviewGrid } from './VideoPreviewGrid';

export function VideoPreviewCard({
  video,
  clip = false,
  position,
  durationSeconds,
  destination,
  horizontal = false,
  onOpen,
  locale,
  t,
}: {
  video: VideoPreview;
  clip?: boolean;
  position?: number;
  durationSeconds?: number | null;
  destination?: Href;
  /** On a wide results row the poster shares the line with the metadata. */
  horizontal?: boolean;
  onOpen?: () => void;
  locale: string;
  t: TFunction;
}) {
  const { post, mediaIndex, poster, duration } = video;
  const warned = isVideoWarned(post);
  const { previewing, triggerProps } = useVideoPreview(warned ? undefined : video.source);
  const handle = getNormalizedUserHandle(post.user);
  const author = post.user.name?.displayName || (handle ? `@${handle}` : '');
  const title =
    videoContentWarning(post) ||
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
  // History is private to the reader. Only a deliberately shared timestamp
  // belongs in a link and can override a more recent position on the player.
  const href: Href =
    destination ??
    (clip
      ? clipTarget(post.id, mediaIndex)
      : watchTarget(post.id, position !== undefined || mediaIndex !== 0 ? mediaIndex : undefined));
  const cardInset = horizontal
    ? 'flex-row items-start px-4 py-2'
    : clip
      ? 'px-[3px] py-1'
      : 'px-1 py-1';
  const thumbnailSize = horizontal
    ? 'w-[240px] aspect-video'
    : clip
      ? 'w-full aspect-[9/16]'
      : 'w-full aspect-video';

  return (
    <View {...triggerProps} className="w-full min-w-0">
      <Link href={href} asChild onPress={onOpen}>
        <LinkSurface
          accessibilityRole="link"
          accessibilityLabel={[
            title,
            author !== title && author,
            boostDisclosure(post, t, locale)?.label,
          ]
            .filter(Boolean)
            .join(', ')}
          className={`min-w-0 w-full gap-2.5 rounded-2xl hover:bg-muted focus-visible:bg-muted ${cardInset}`}
        >
          <View
            className={`${thumbnailSize} items-center justify-center overflow-hidden rounded-xl bg-muted`}
          >
            {previewing ? (
              <CardPreview
                source={video.source}
                poster={poster}
                fallbackSource={video.fallbackSource}
              />
            ) : poster && !warned ? (
              <Image
                source={poster}
                loading="lazy"
                contentFit="cover"
                style={{ width: '100%', height: '100%' }}
              />
            ) : (
              <OxyVideo size="md" color="currentColor" />
            )}
            {duration !== undefined && !clip && (
              <Text className="absolute bottom-1.5 right-1.5 rounded bg-black/80 px-1.5 py-0.5 text-xs font-semibold text-white">
                {formatDuration(duration)}
              </Text>
            )}
            {(position !== undefined || destination !== undefined) && (
              <ViewerResumeBar
                postId={post.id}
                mediaIndex={mediaIndex}
                position={position}
                duration={durationSeconds || duration}
              />
            )}
          </View>
          <View className={`min-w-0 flex-row gap-2 px-0.5 ${horizontal ? 'flex-1' : ''}`}>
            {!clip && (
              <Avatar
                source={post.user.avatar ?? undefined}
                size={32}
                variant={MEDIA_VARIANT_AVATAR}
              />
            )}
            <View className="min-w-0 flex-1 gap-1">
              <Text
                numberOfLines={2}
                className={
                  !clip
                    ? 'text-base font-semibold text-foreground'
                    : 'text-sm font-semibold text-foreground'
                }
              >
                {title}
              </Text>
              {author && author !== title && !clip ? (
                <Text numberOfLines={1} className="text-sm text-muted-foreground">
                  {author}
                </Text>
              ) : null}
              <VideoMetadataRow post={post} metadata={metadata} />
            </View>
          </View>
        </LinkSurface>
      </Link>
      {previewing && <PreviewSoundButton atStart={horizontal} />}
    </View>
  );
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
