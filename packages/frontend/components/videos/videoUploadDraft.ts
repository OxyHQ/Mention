import type { DocumentPickerAsset } from 'expo-document-picker';
import { COMMUNITY_POST_TITLE_MAX_LENGTH } from '@mention/shared-types/community';
import {
  MAX_POST_TEXT_LENGTH,
  PostVisibility,
  type CreatePostRequest,
  type HydratedPost,
  type MediaItem,
  type ReplyPermission,
} from '@mention/shared-types/post';
import { isClipsVideo, videoHeightToWidth } from '@mention/shared-types/videoKind';
import type { LocalCapture } from '@/components/Camera/useCaptureUpload';
import { watchTarget } from '@/components/watch/watchRoutes';
import { clipTarget } from '@/lib/clipsDestination';
import { buildCapturePost } from '@/utils/buildCapturePost';

export type VideoAudience =
  PostVisibility.PUBLIC | PostVisibility.FOLLOWERS_ONLY | PostVisibility.PRIVATE;

export interface VideoDetails {
  title: string;
  description: string;
  visibility: VideoAudience;
  replyPermission: ReplyPermission[];
  quotesDisabled: boolean;
  reviewReplies: boolean;
  sensitive: boolean;
}

export const blankVideo: VideoDetails = {
  title: '',
  description: '',
  visibility: PostVisibility.PUBLIC,
  replyPermission: ['anyone'],
  quotesDisabled: false,
  reviewReplies: false,
  sensitive: false,
};

export function videoTitle(name: string): string {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  return base.replace(/[-_]+/g, ' ').trim().slice(0, COMMUNITY_POST_TITLE_MAX_LENGTH);
}

export function pickedVideo(asset: DocumentPickerAsset): LocalCapture | undefined {
  const mimeType = (asset.mimeType || asset.file?.type)?.toLowerCase();
  if (!asset.uri || !mimeType?.startsWith('video/') || asset.size === 0) return;
  return { uri: asset.uri, name: asset.name, mimeType, kind: 'video', file: asset.file };
}

export function canPublishVideo(draft: VideoDetails, fileId?: string) {
  const title = draft.title.trim();
  return Boolean(
    fileId?.trim() &&
      title &&
      title.length <= COMMUNITY_POST_TITLE_MAX_LENGTH &&
      draft.description.trim().length <= MAX_POST_TEXT_LENGTH,
  );
}

export function videoRequest(
  fileId: string,
  draft: VideoDetails,
  supervised: boolean,
  scheduledAt: Date | null,
): CreatePostRequest {
  const base = buildCapturePost({ id: fileId, type: 'video' });
  return {
    ...base,
    content: { ...base.content, title: draft.title.trim(), text: draft.description.trim() },
    visibility: supervised ? PostVisibility.PRIVATE : draft.visibility,
    replyPermission: draft.replyPermission,
    reviewReplies: draft.reviewReplies,
    quotesDisabled: draft.quotesDisabled,
    ...(draft.sensitive ? { metadata: { isSensitive: true } } : {}),
    ...(scheduledAt ? { status: 'scheduled', scheduledFor: scheduledAt.toISOString() } : {}),
  };
}

/** Prefer Oxy's stored shape, then the label, then the frame read by the
 * picker preview. Unknown uploads keep the upload screen's Watch fallback. */
export function opensInClips(aspectRatio?: number, published?: MediaItem) {
  if (published && (videoHeightToWidth(published) !== undefined || published.orientation)) {
    return isClipsVideo(published);
  }
  return Boolean(
    aspectRatio &&
      Number.isFinite(aspectRatio) &&
      aspectRatio > 0 &&
      isClipsVideo({ type: 'video', aspectRatio }),
  );
}

export function videoDestination(
  { id, post }: { id: string; post?: Pick<HydratedPost, 'content' | 'attachments'> },
  fileId: string,
  aspectRatio?: number,
) {
  const media = post?.content?.media?.length
    ? post.content.media
    : (post?.attachments?.media ?? []);
  let index = media.findIndex((item) => item.type === 'video' && item.id === fileId);
  if (index < 0) index = media.findIndex((item) => item.type === 'video');
  const clip = opensInClips(aspectRatio, media[index]);
  return clip ? clipTarget(id, Math.max(0, index)) : watchTarget(id, Math.max(0, index));
}
