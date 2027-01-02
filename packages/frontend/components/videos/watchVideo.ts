import type { OxyServices } from '@oxy.so/core';
import type { HydratedPost } from '@mention/shared-types';
import { isClipsVideo } from '@mention/shared-types/videoKind';
import { proxyExternalUrl, videoPosterUrl } from '@/utils/mediaUrls';
import { isVideoMediaRef, readMediaAspectRatio, readMediaDurationSec } from '@/utils/mediaTypes';

export type WatchPost = Pick<
  HydratedPost,
  | 'id'
  | 'content'
  | 'attachments'
  | 'user'
  | 'metadata'
  | 'engagement'
  | 'paidPromotion'
  | 'promotionBalance'
  | 'promotionBarred'
>;

export function watchVideo(
  post: WatchPost,
  assets: Pick<OxyServices, 'assets'> | null | undefined,
  index?: number,
) {
  const media = post.content.media ?? post.attachments.media ?? [];
  const mediaIndex =
    index ??
    media.findIndex((item) => item.type === 'video' && !item.gifLike && !isClipsVideo(item));
  const item = media[mediaIndex];
  if (
    !item ||
    item.gifLike ||
    !isVideoMediaRef(item.id || item.url || '', { mediaType: item.type })
  )
    return null;

  const raw = item.id || '';
  const original =
    item.url || (raw.startsWith('http') ? proxyExternalUrl(raw) : assets?.assets.publicUrl(raw));
  const source = item.hlsUrl || original;
  if (!source) return null;

  return {
    post,
    mediaIndex,
    source,
    fallbackSource: original === source ? undefined : original,
    poster: item.posterUrl || item.thumbUrl || videoPosterUrl(raw || item.url || '', assets),
    duration: readMediaDurationSec(item),
  };
}

export type VideoPreview = NonNullable<ReturnType<typeof watchVideo>>;

export function portraitVideo(
  post: WatchPost,
  assets: Pick<OxyServices, 'assets'> | null | undefined,
) {
  const media = post.content.media ?? post.attachments.media ?? [];
  const index = media.findIndex((item) => {
    if (item.type !== 'video' || item.gifLike) return false;
    // Unknown size can still open a clip permalink, but is not a portrait recommendation.
    return (
      (readMediaAspectRatio(item) !== undefined || item.orientation === 'portrait') &&
      isClipsVideo(item)
    );
  });
  return index < 0 ? null : watchVideo(post, assets, index);
}
