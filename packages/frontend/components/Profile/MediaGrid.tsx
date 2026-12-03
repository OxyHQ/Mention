import { MediaGridSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import type React from 'react';
import { useCallback, useMemo } from 'react';
import { TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@oxy.so/bloom/theme';
import { RiStackLine } from '@oxy.so/bloom/icons/RiStackLine';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import type { FeedItem } from '@/db';
import type { HydratedPostSummary, MediaItem } from '@mention/shared-types';
import { LiveVideoPosterCell } from './LiveVideoPosterCell.bloom';
import { isVideoMediaRef, readMediaDurationSec } from '@/utils/mediaTypes';
import { isPostWarned } from '@/utils/postWarning';
import { SensitiveThumbnail } from '@/components/common/SensitiveMediaCover';
import { useProfileMediaFeed } from './useProfileMediaFeed';
import { ProfileGridList, type ProfileGridEntry } from './ProfileGridList';
import { useImageTransition } from '@/hooks/useImageTransition';
import { toElement } from '@oxy.so/bloom-language/core';

interface MediaGridProps {
  userId?: string;
  isPrivate?: boolean;
  isOwnProfile?: boolean;
  ownsScroll?: boolean;
  listHeaderComponent?: React.ReactElement | null;
  listContentHeaderComponent?: React.ReactElement | null;
  listStickyHeaderComponent?: React.ReactElement | null;
  contentContainerStyle?: React.ComponentProps<typeof View>['style'];
}

interface MediaGridEntry extends ProfileGridEntry {
  uri: string;
  isVideo: boolean;
  isCarousel: boolean;
  /**
   * The media's own post, or the post it is borrowed through, is warned: the
   * cell draws the covered tile and requests nothing.
   */
  concealed: boolean;
  /**
   * Play count of the post this cell's media came from — set on video entries
   * only, so the type says outright that image cells carry neither of these.
   * Per-POST, so two videos in one post repeat it, exactly as `isCarousel`
   * already paints on every one of a post's cells. Fetch-time value: the cell
   * prefers the live count from the shared cache when the post is in it.
   */
  views?: number | null;
  /**
   * The post {@link MediaGridEntry.views} describes, which is NOT always
   * {@link ProfileGridEntry.postId}: a boost/quote with no media of its own
   * borrows the ORIGINAL's media, and `postId` stays the outer post so the tap
   * still opens what the viewer sees on the profile. Subscribing to `postId`
   * there would paint the BOOST's count under the original's video.
   */
  viewsPostId?: string;
  /** Duration of THIS item's video, in seconds. Per-item, so per-cell correct. */
  durationSec?: number;
}

const CAROUSEL_ICON_SIZE = 12;
const COVERED_ICON_SIZE = 32;
const INITIAL_RENDER_COUNT = 18;
const WINDOW_SIZE = 7;

// Grid image thumbnail from the server-resolved media object (`thumbUrl`,
// fallback `url`).
const resolveImageUri = (ref: MediaItem): string | undefined =>
  ref.thumbUrl || ref.url || undefined;

// Static video still from the server-resolved media object (`thumbUrl`, fallback
// `posterUrl`). `thumbUrl` comes FIRST because a grid cell is ~130px and
// `posterUrl` is sized for a full-width player — an order of magnitude more
// bytes than this surface can show. Both fields are a still image for a video of
// EITHER origin (the resolver points a federated video's `thumbUrl` at its
// extracted poster, not at the proxied video), so this order is safe.
// Undefined → icon placeholder; a 404/error from the URL is handled by the
// cell's own image-error fallback.
const resolveVideoPosterUri = (ref: MediaItem): string | undefined =>
  ref.thumbUrl || ref.posterUrl || undefined;

const MediaGrid: React.FC<MediaGridProps> = ({
  userId,
  isPrivate,
  isOwnProfile,
  ownsScroll,
  listHeaderComponent,
  listContentHeaderComponent,
  listStickyHeaderComponent,
  contentContainerStyle,
}) => {
  const imageFade = useImageTransition(150);
  const router = useRouter();
  const theme = useTheme();
  const { t } = useTranslation();
  const { primaryFeed, postsFeed, items, loadMore, restorationKey } = useProfileMediaFeed({
    userId,
    isPrivate,
    isOwnProfile,
  });

  const mediaItems = useMemo<MediaGridEntry[]>(() => {
    const out: MediaGridEntry[] = [];

    const pushUris = (
      post: HydratedPostSummary,
      targetId: string,
      sources: MediaItem[],
      concealed: boolean,
    ) => {
      const seen = new Set<string>();

      sources.forEach((ref, idx) => {
        // Dedup/video-detection key is the raw id/url; resolution reads the
        // object's server URLs first (handled inside the resolvers).
        const key = ref.id || ref.url;
        if (!key) return;
        const isVideo = isVideoMediaRef(key, { mediaType: ref.type });

        if (seen.has(key)) return;
        seen.add(key);

        if (isVideo) {
          // For videos the cell renders a static poster; an empty/unresolvable
          // poster still produces a placeholder cell, so a video entry is
          // always valid.
          const posterUri = concealed ? undefined : resolveVideoPosterUri(ref);
          out.push({
            postId: targetId,
            uri: posterUri ?? '',
            concealed,
            isVideo: true,
            isCarousel: sources.length > 1,
            mediaIndex: idx,
            // `post`, not the outer feed item: for a boost/quote with no
            // media of its own the media belongs to the ORIGINAL, and the
            // count has to describe the video being shown. The live
            // subscription has to follow that same post, hence the id.
            views: post.engagement?.views,
            viewsPostId: post.id ? String(post.id) : undefined,
            durationSec: readMediaDurationSec(ref),
          });
          return;
        }

        const uri = resolveImageUri(ref);
        if (!uri) return; // Images require a resolvable uri.
        out.push({
          postId: targetId,
          uri: concealed ? '' : uri,
          concealed,
          isVideo: false,
          isCarousel: sources.length > 1,
          mediaIndex: idx,
        });
      });
    };

    // `through` is the profile's own post. Its warning covers whatever it shows,
    // and a borrowed original's warning covers it too: either is enough.
    const extractFrom = (post: HydratedPostSummary, targetId: string, through = post) => {
      // The server-resolved `content.media` objects carry the final URLs
      // (url/thumbUrl/posterUrl) — the single source for grid thumbnails.
      const media = post.content?.media;
      if (!Array.isArray(media) || media.length === 0) return;
      pushUris(post, targetId, media, isPostWarned(post) || isPostWarned(through));
    };

    for (const rawPost of items) {
      const p: FeedItem = rawPost;
      extractFrom(p, String(p.id));

      const ownMedia = p.content?.media;
      if (Array.isArray(ownMedia) && ownMedia.length > 0) continue;

      // Related media is embedded by the canonical hydrated contract, so it
      // works identically on web and native without a second SQLite lookup.
      const embeddedOriginal = p.repost?.originalPost ?? p.quotedPost ?? p.originalPost ?? null;
      if (embeddedOriginal) {
        extractFrom(embeddedOriginal, String(p.id), p);
      }
    }

    return out;
  }, [items]);

  const renderCell = useCallback(
    (item: MediaGridEntry, itemSize: number) => {
      const handlePress = () => {
        if (item.isVideo) {
          router.push(`/videos?postId=${item.postId}`);
        } else {
          router.push(`/p/${item.postId}`);
        }
      };

      return (
        <TouchableOpacity
          activeOpacity={0.8}
          style={{ width: itemSize, height: itemSize }}
          onPress={handlePress}
        >
          {item.isVideo ? (
            toElement(
              LiveVideoPosterCell({
                posterUri: item.uri || undefined,
                concealed: item.concealed,
                size: itemSize,
                placeholderColor: theme.colors.textSecondary,
                viewsPostId: item.viewsPostId,
                fallbackViews: item.views,
                durationSec: item.durationSec,
                scrim: true,
              }),
            )
          ) : item.concealed ? (
            <SensitiveThumbnail iconSize={COVERED_ICON_SIZE} color={theme.colors.textSecondary} />
          ) : (
            <Image
              source={{ uri: item.uri }}
              className="bg-muted"
              style={{ width: '100%', height: '100%' }}
              contentFit="cover"
              transition={imageFade}
              cachePolicy="memory-disk"
            />
          )}
          {item.isCarousel && (
            <View
              className="absolute top-1 right-1 rounded p-0.5"
              style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)' }}
            >
              <RiStackLine width={CAROUSEL_ICON_SIZE} height={CAROUSEL_ICON_SIZE} fill="white" />
            </View>
          )}
        </TouchableOpacity>
      );
    },
    [router, theme.colors.textSecondary],
  );

  // Loading state first; if no items yet and feeds are still loading, show spinner
  const isLoading = (!primaryFeed && !postsFeed) || primaryFeed?.isLoading || postsFeed?.isLoading;
  const emptyContent =
    isLoading && mediaItems.length === 0
      ? toElement(MediaGridSkeleton())
      : !isLoading && mediaItems.length === 0
        ? toElement(
            EmptyState({
              title: t('profile.media.empty.title', { defaultValue: 'No media posts yet' }),
              subtitle: t('profile.media.empty.subtitle', {
                defaultValue: 'Photos and videos you share will appear here.',
              }),
              illustration: 'media',
              containerStyle: { flex: 1 },
            }),
          )
        : null;

  if (!ownsScroll && emptyContent) {
    return emptyContent;
  }

  return (
    <ProfileGridList
      restorationKey={restorationKey}
      data={mediaItems}
      renderCell={renderCell}
      containerClassName="bg-card"
      initialNumToRender={INITIAL_RENDER_COUNT}
      windowSize={WINDOW_SIZE}
      ownsScroll={ownsScroll}
      listHeaderComponent={listHeaderComponent}
      listContentHeaderComponent={listContentHeaderComponent}
      listStickyHeaderComponent={listStickyHeaderComponent}
      emptyComponent={emptyContent}
      contentContainerStyle={contentContainerStyle}
      onEndReached={loadMore}
    />
  );
};

export default MediaGrid;
