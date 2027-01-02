import type React from 'react';
import { useMemo } from 'react';
import { Text, View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { useAuth } from '@oxy.so/services/ui/client';
import { useCanPost } from '@/hooks/useCanPost';
import { useTheme } from '@oxy.so/bloom/theme';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/common/EmptyState';
import VideoPosterCell from '@/components/common/VideoPosterCell';
import { MediaGridSkeleton } from '@/components/loading/ContentSkeleton';
import { Link, useRouter } from '@/lib/navigation/router';
import { LinkSurface } from '@/components/common/LinkSurface';
import { useViewCountSelector } from '@/stores/postsStore';
import { isClipsVideo } from '@mention/shared-types/videoKind';
import { isVideoMediaRef, readMediaDurationSec } from '@/utils/mediaTypes';
import { videoPosterUrl } from '@/utils/mediaUrls';
import { boostDisclosure, type BoostablePost } from '@/components/Post/Boost/boostBalance';
import { VideoMetadataRow } from '@/components/videos/VideoMetadataRow';
import { videoPublicationDate, videoViewCount } from '@/components/videos/videoMetadata';
import { isVideoWarned, videoContentWarning } from '@/components/videos/videoWarning';
import { watchTarget } from '@/components/watch/watchRoutes';
import { clipTarget } from '@/lib/clipsDestination';
import { ViewerResumeBar } from '@/components/videos/ViewerResumeBar';
import { useProfileMediaFeed } from './useProfileMediaFeed';
import { ProfileGridList, type ProfileGridEntry } from './ProfileGridList';
import type { ProfileGridLayout } from './ProfileGridList.types';

interface VideosGridProps {
  tab: 'watch' | 'clips';
  userId?: string;
  isPrivate?: boolean;
  isOwnProfile?: boolean;
  ownsScroll?: boolean;
  listHeaderComponent?: React.ReactElement | null;
  listContentHeaderComponent?: React.ReactElement | null;
  listStickyHeaderComponent?: React.ReactElement | null;
  contentContainerStyle?: React.ComponentProps<typeof View>['style'];
}

interface VideoGridEntry extends ProfileGridEntry {
  title?: string;
  posterUri?: string;
  views?: number | null;
  durationSec?: number;
  resume?: number;
  createdAt: string;
  landscape: boolean;
  post: BoostablePost;
}

const thumbnailHeight = (width: number) => Math.round((width * 9) / 16);
const clipHeight = (width: number) => Math.round((width * 16) / 9);
const profileVideoLayout: ProfileGridLayout = {
  columns: 2,
  gap: 12,
  inset: 12,
  cellHeight: (width) => thumbnailHeight(width) + 76,
};
const profileClipLayout: ProfileGridLayout = {
  columns: 3,
  gap: 8,
  inset: 12,
  cellHeight: (width) => clipHeight(width) + 76,
};

function ProfileVideoCard({ video, width }: { video: VideoGridEntry; width: number }) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const liveViews = useViewCountSelector(video.postId);
  const views = videoViewCount(t, locale, liveViews === undefined ? video.views : liveViews, true);
  const date = videoPublicationDate(video.createdAt, locale).relative;
  const metadata = video.landscape ? [views, date].filter(Boolean).join(' · ') : views;
  const title = video.title || t('videos.reel', { defaultValue: 'Video' });
  const destination = video.landscape
    ? watchTarget(video.postId, video.mediaIndex)
    : clipTarget(video.postId, video.mediaIndex);

  return (
    <Link href={destination} asChild>
      <LinkSurface
        accessibilityRole="link"
        accessibilityLabel={[title, boostDisclosure(video.post, t, i18n.language)?.label]
          .filter(Boolean)
          .join(', ')}
        testID="profile-video-card"
        className="gap-2 rounded-xl pb-2 hover:bg-muted focus-visible:bg-muted"
        style={{ width }}
      >
        <View className="overflow-hidden rounded-xl">
          <VideoPosterCell
            posterUri={video.posterUri}
            size={width}
            height={video.landscape ? thumbnailHeight(width) : clipHeight(width)}
            placeholderColor={theme.colors.textSecondary}
            durationSec={video.durationSec}
          />
          <ViewerResumeBar
            postId={video.postId}
            mediaIndex={video.mediaIndex}
            position={video.resume}
            duration={video.durationSec}
          />
        </View>
        <View className="min-w-0 gap-1 px-1">
          <Text numberOfLines={2} className="text-sm font-semibold leading-5 text-foreground">
            {title}
          </Text>
          <VideoMetadataRow post={video.post} metadata={metadata} />
        </View>
      </LinkSurface>
    </Link>
  );
}

export default function VideosGrid({
  tab,
  userId,
  isPrivate,
  isOwnProfile,
  ownsScroll,
  listHeaderComponent,
  listContentHeaderComponent,
  listStickyHeaderComponent,
  contentContainerStyle,
}: VideosGridProps) {
  const { oxyServices } = useAuth();
  const canPost = useCanPost();
  const { t } = useTranslation();
  const router = useRouter();
  const { primaryFeed, postsFeed, items, loadMore, restorationKey } = useProfileMediaFeed({
    userId,
    isPrivate,
    isOwnProfile,
    filter: 'videos',
  });

  const videos = useMemo<VideoGridEntry[]>(() => {
    return items.flatMap((post) => {
      if (!post.id) return [];
      const seen = new Set<string>();
      const media = post.content.media ?? post.attachments.media ?? [];
      return media.flatMap((ref, mediaIndex) => {
        const key = ref.id || ref.url || '';
        if (!key || seen.has(key) || ref.gifLike || !isVideoMediaRef(key, { mediaType: ref.type }))
          return [];
        const clip = isClipsVideo(ref);
        if (clip !== (tab === 'clips')) return [];
        seen.add(key);
        return [
          {
            postId: post.id,
            mediaIndex,
            title:
              videoContentWarning(post) || post.content.title?.trim() || post.content.text?.trim(),
            posterUri: isVideoWarned(post)
              ? undefined
              : ref.thumbUrl || ref.posterUrl || videoPosterUrl(key, oxyServices),
            views: post.engagement.views,
            durationSec: readMediaDurationSec(ref),
            createdAt: post.metadata.createdAt,
            landscape: !clip,
            post,
            resume:
              (post.viewerState.resumeMediaIndex ?? 0) === mediaIndex
                ? post.viewerState.resumePosition
                : undefined,
          },
        ];
      });
    });
  }, [items, oxyServices, tab]);

  const isLoading =
    ((!primaryFeed && !postsFeed) || primaryFeed?.isLoading || postsFeed?.isLoading) &&
    videos.length === 0;
  const emptyContent = isLoading ? (
    <MediaGridSkeleton />
  ) : videos.length === 0 ? (
    <View className="items-center gap-3 p-3">
      <EmptyState
        title={t(tab === 'clips' ? 'profile.clips.empty.title' : 'profile.videos.empty.title')}
        subtitle={tab === 'clips' ? t('profile.clips.empty.subtitle') : undefined}
        sticker="profileVideos"
      />
      {primaryFeed?.hasMore && primaryFeed.nextCursor ? (
        <Button appearance="outline" onPress={loadMore}>
          {t('common.loadMore')}
        </Button>
      ) : null}
    </View>
  ) : null;
  const gridHeader =
    isOwnProfile && canPost ? (
      <View className="items-end px-3 py-3">
        <Button size="sm" appearance="outline" onPress={() => router.push('/video-upload')}>
          {t('videos.upload', { defaultValue: 'Upload video' })}
        </Button>
      </View>
    ) : videos.length > 0 ? (
      <View className="h-3" />
    ) : null;

  return (
    <ProfileGridList
      restorationKey={`${restorationKey}:${tab}`}
      data={videos}
      renderCell={(video, width) => <ProfileVideoCard video={video} width={width} />}
      containerClassName="w-full"
      layout={tab === 'clips' ? profileClipLayout : profileVideoLayout}
      leadingComponent={gridHeader}
      ownsScroll={ownsScroll}
      listHeaderComponent={listHeaderComponent}
      listContentHeaderComponent={listContentHeaderComponent}
      listStickyHeaderComponent={listStickyHeaderComponent}
      emptyComponent={emptyContent}
      contentContainerStyle={contentContainerStyle}
      onEndReached={loadMore}
    />
  );
}
