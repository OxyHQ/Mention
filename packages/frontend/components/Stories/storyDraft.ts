import type { ImagePickerAsset } from 'expo-image-picker';
import type { HydratedPost } from '@mention/shared-types/post';
import {
  MAX_STORY_TEXT_LENGTH,
  type CreateStoryRequest,
  type StoryMediaFit,
} from '@mention/shared-types/story';
import { toReaderText } from '@mention/shared-types/textEntities';
import type { LocalCapture } from '@/components/Camera/useCaptureUpload';
import type { StoryFrame } from './tray';

export const backgrounds = [
  ['#6d28d9', '#db2777'],
  ['#0ea5e9', '#6d28d9'],
  ['#f97316', '#db2777'],
  ['#16a34a', '#0ea5e9'],
  ['#111827', '#374151'],
  ['#facc15', '#f97316'],
  ['#0f766e', '#14b8a6'],
  ['#be123c', '#7c2d12'],
] as const;

export type StoryCapture = LocalCapture & {
  fit: StoryMediaFit;
  width?: number;
  height?: number;
  duration?: number;
};

export interface StoryDraft {
  words: string;
  media?: StoryCapture;
  post?: HydratedPost;
  colors: readonly [string, string];
}

export function galleryCapture(asset: ImagePickerAsset): StoryCapture | undefined {
  const kind = asset.type ?? asset.mimeType?.split('/')[0];
  if (!asset.uri || /^https?:/i.test(asset.uri) || (kind !== 'image' && kind !== 'video')) return;
  return {
    kind,
    uri: asset.uri,
    mimeType: asset.mimeType || (kind === 'video' ? 'video/mp4' : 'image/jpeg'),
    fit: 'contain',
    width: Number.isInteger(asset.width) && asset.width > 0 ? asset.width : undefined,
    height: Number.isInteger(asset.height) && asset.height > 0 ? asset.height : undefined,
    duration:
      kind === 'video' && asset.duration && asset.duration > 0 && Number.isFinite(asset.duration)
        ? asset.duration / 1000
        : undefined,
  };
}

export function storyPreview({ post, media, words, colors }: StoryDraft): StoryFrame {
  const [background, backgroundEnd] = colors;
  const base = { background, backgroundEnd, fit: 'cover' as const, overlays: [] };
  if (post) {
    const assets = post.content.media ?? [];
    const text = toReaderText(post.content.text ?? '').trim();
    return {
      ...base,
      kind: 'post',
      sharedPost: {
        id: post.id,
        available: post.metadata?.visibility === 'public',
        user: post.user,
        text: text.length > 280 ? `${text.slice(0, 279)}…` : text,
        media:
          assets.find((item) => item.type === 'video') ??
          assets.find((item) => item.type === 'image'),
      },
    };
  }
  if (media) {
    return { kind: media.kind, text: words.trim(), url: media.uri, fit: media.fit, overlays: [] };
  }
  return { ...base, kind: 'text', text: words.trim() };
}

/** Only the uploaded asset id or public post reference goes over the wire.
 * A caption belongs to a photo or movie. The shared post keeps its own text. */
export function storyRequest(
  { post, media, words, colors }: StoryDraft,
  audience: 'everyone' | 'close_friends',
  mediaId?: string,
): CreateStoryRequest | undefined {
  const [background, backgroundEnd] = colors;
  if (post) {
    if (!post.id || post.metadata?.visibility !== 'public' || media) return;
    return { kind: 'post', sharedPostId: post.id, background, backgroundEnd, audience };
  }
  const text = words.trim();
  if (text.length > MAX_STORY_TEXT_LENGTH) return;
  if (media) {
    if (!mediaId || mediaId.trim() !== mediaId || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(mediaId))
      return;
    return {
      kind: media.kind,
      mediaId,
      text: text || undefined,
      fit: media.fit,
      width: media.width,
      height: media.height,
      duration: media.duration,
      audience,
    };
  }
  if (text) return { kind: 'text', text, background, backgroundEnd, audience };
}
