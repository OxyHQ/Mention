import type { MediaItem } from '@mention/shared-types/post';
import type { PostSearchVideoFilters } from '@mention/shared-types/search';
import { isClipsVideo } from '@mention/shared-types/videoKind';
import { useAuth } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';
import PostItem from '@/components/Feed/PostItem';
import { VideoPreviewCard } from '@/components/videos/VideoPreviewCard';
import { watchVideo } from '@/components/videos/watchVideo';
import { clipTarget } from '@/lib/clipsDestination';
import type { SearchPostResult } from '@/services/searchService';
import { readMediaAspectRatio, readMediaDurationSec } from '@/utils/mediaTypes';

// GET /search returns the whole post. A later attachment can be the one
// matching both filters. Keep its original index for the Watch or Clips link.
function matches(item: MediaItem, { duration, orientation }: PostSearchVideoFilters) {
  if (item.type !== 'video' || item.gifLike) return false;
  if (duration) {
    const seconds = readMediaDurationSec(item);
    if (!seconds) return false;
    const band = seconds < 4 * 60 ? 'short' : seconds > 20 * 60 ? 'long' : 'medium';
    if (band !== duration) return false;
  }
  if (orientation) {
    const target = orientation === 'vertical' ? 'portrait' : 'landscape';
    if (item.orientation) return item.orientation === target;
    const ratio = readMediaAspectRatio(item);
    return ratio !== undefined && (target === 'portrait' ? ratio < 1 : ratio > 1);
  }
  return true;
}

export default function VideoSearchResult({
  post,
  filters,
  horizontal,
  onOpen,
}: {
  post: SearchPostResult;
  filters: PostSearchVideoFilters;
  horizontal: boolean;
  onOpen: () => void;
}) {
  const { oxyServices } = useAuth();
  const { t, i18n } = useTranslation();
  const media = post.content.media ?? post.attachments.media ?? [];
  const index = media.findIndex((item) => matches(item, filters));
  const video = index >= 0 && watchVideo(post, oxyServices, index);
  if (!video) return <PostItem post={post} onOpen={onOpen} />;
  return (
    <VideoPreviewCard
      video={video}
      destination={isClipsVideo(media[index]) ? clipTarget(post.id, index) : undefined}
      horizontal={horizontal}
      onOpen={onOpen}
      locale={i18n.resolvedLanguage || i18n.language}
      t={t}
    />
  );
}
