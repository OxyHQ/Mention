/**
 * What the Videos tab hands its Compose island (`Sources/VideosIsland/VideosData.bloom`, the same
 * shapes): each reel as `VideoItem` draws it, from the tab's own `VideoPost`s, and the strings.
 */
import type { TFunction } from 'i18next';
import type { HydratedPost } from '@mention/shared-types';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { type FeedIslandAuthor, islandAuthor } from '@/components/Feed/island/feedIslandData';
import { postAcceptsReplies } from '@/utils/postReplies';

/** `VideoItem`'s caption toggle shows past this many characters (videos.tsx). */
export const CAPTION_EXPAND_MIN_CHARS = 80;

/** The part of the tab's `VideoPost` a reel reads. */
export type VideoIslandSource = HydratedPost & {
  videoUrl: string;
  fallbackVideoUrl?: string;
  posterUrl?: string;
};

export interface VideoIslandReel {
  id: string;
  url: string;
  fallbackUrl?: string;
  poster?: string;
  author: FeedIslandAuthor;
  caption: string;
  expandable: boolean;
  likes: number;
  replies: number;
  reposts: number;
  isLiked: boolean;
  isReposted: boolean;
  isSaved: boolean;
  canReply: boolean;
}

export interface VideoIslandLabels {
  originalAudio: string;
  more: string;
  less: string;
  like: string;
  reply: string;
  repost: string;
  send: string;
  save: string;
  share: string;
}

export interface VideosIslandProps {
  reels: VideoIslandReel[];
  labels: VideoIslandLabels;
  videoMuted: boolean;
  bottomInset: number;
}

/** A reel as `VideoItem` draws it: the author's display name (none is none), the handle, the text. */
export function videoIslandReel(
  item: VideoIslandSource,
  t: TFunction,
  replies?: number,
): VideoIslandReel {
  const caption = item.content?.text?.trim() || '';
  return {
    id: item.id,
    url: item.videoUrl,
    fallbackUrl: item.fallbackVideoUrl,
    poster: item.posterUrl,
    author: {
      ...islandAuthor(item.user),
      name: item.user?.name?.displayName ?? '',
      handle: getNormalizedUserHandle(item.user) || t('common.unknown'),
    },
    caption,
    expandable: caption.length > CAPTION_EXPAND_MIN_CHARS,
    likes: item.engagement?.likes ?? 0,
    replies: replies ?? item.engagement?.replies ?? 0,
    reposts: item.engagement?.boosts ?? 0,
    isLiked: Boolean(item.viewerState?.isLiked),
    isReposted: Boolean(item.viewerState?.isBoosted),
    isSaved: Boolean(item.viewerState?.isSaved),
    canReply: postAcceptsReplies(item),
  };
}

export function videoIslandLabels(t: TFunction): VideoIslandLabels {
  return {
    originalAudio: t('videos.original_audio'),
    more: t('videos.more'),
    less: t('videos.less'),
    like: t('videos.like'),
    reply: t('common.reply'),
    repost: t('post.repostOptions'),
    send: t('videos.sendInAllo'),
    save: t('postActions.save'),
    share: t('videos.share'),
  };
}
