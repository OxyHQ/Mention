import type { ImagePickerAsset } from 'expo-image-picker';
import type { HydratedPost } from '@mention/shared-types/post';
import {
  MAX_STORY_ANSWER_LENGTH,
  MAX_STORY_TEXT_LENGTH,
  type CreateStoryRequest,
  type StoryMediaFit,
} from '@mention/shared-types/story';
import { toReaderText } from '@mention/shared-types/textEntities';
import type { LocalCapture } from '@/components/Camera/useCaptureUpload';
import type { StoryFrame } from './tray';
import type { StoryStickerDraft } from './StoryMedia';
import { isFileId, storyOverlays, type DraftLayer } from './storyLayerDraft';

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
  sticker?: StoryStickerDraft;
  layers?: DraftLayer[];
  colors: readonly [string, string];
}

export function validStorySticker(sticker: StoryStickerDraft) {
  if (sticker.kind === 'add_yours') {
    return (
      !!sticker.overlayId.trim() && !!sticker.prompt.trim() && sticker.prompt.trim().length <= 80
    );
  }
  const answer = sticker.answer.trim();
  const question = sticker.question.trim();
  return (
    !!answer && !!question && answer.length <= MAX_STORY_ANSWER_LENGTH && question.length <= 80
  );
}

/** Share the question and the chosen words only. The respondent's identity
 * and the private response id never enter an editable layer. */
export function seedLayers(sticker?: StoryStickerDraft): DraftLayer[] {
  if (sticker?.kind !== 'answer' || !validStorySticker(sticker)) return [];
  return [
    {
      id: 'answer',
      rotation: 0,
      kind: 'question',
      x: 0.5,
      y: 0.45,
      text: sticker.question.trim(),
      question: { answer: sticker.answer.trim() },
    },
  ];
}

function draftLayers({ layers, sticker, words, media }: StoryDraft): DraftLayer[] {
  const content = layers ?? seedLayers(sticker);
  const caption = words.trim();
  // A colour story's caption sits below the shared response. A photo or
  // movie already has a caption field of its own.
  if (media || !caption || !content.some((layer) => layer.question?.answer)) return content;
  return [...content, { id: 'caption', kind: 'text', rotation: 0, x: 0.5, y: 0.75, text: caption }];
}

export function galleryCapture(asset: ImagePickerAsset): StoryCapture | undefined {
  const kind = asset.type ?? asset.mimeType?.split('/')[0];
  if (!asset.uri || /^https?:/i.test(asset.uri) || (kind !== 'image' && kind !== 'video')) return;
  return {
    kind,
    uri: asset.uri,
    ...(kind === 'image' && asset.file ? { file: asset.file } : {}),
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

export function storyPreview(draft: StoryDraft): StoryFrame {
  const { post, media, words, colors } = draft;
  const [background, backgroundEnd] = colors;
  const overlays = draftLayers(draft);
  const base = { background, backgroundEnd, fit: 'cover' as const, overlays };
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
    return { kind: media.kind, text: words.trim(), url: media.uri, fit: media.fit, overlays };
  }
  return {
    ...base,
    kind: 'text',
    text: overlays.some((layer) => layer.id === 'caption' || layer.question?.answer)
      ? undefined
      : words.trim(),
  };
}

/** Only the uploaded asset id or public post reference goes over the wire.
 * A caption belongs to a photo or movie. The shared post keeps its own text. */
export function storyRequest(
  draft: StoryDraft,
  audience: 'everyone' | 'close_friends',
  mediaId?: string,
  uploads?: ReadonlyMap<string, string>,
): CreateStoryRequest | undefined {
  const { post, media, words, colors, sticker } = draft;
  const [background, backgroundEnd] = colors;
  const text = words.trim();
  if (text.length > MAX_STORY_TEXT_LENGTH || (sticker && !validStorySticker(sticker))) return;
  const overlays = storyOverlays(draftLayers(draft), uploads);
  if (!overlays) return;
  const attachment = {
    ...(sticker?.kind === 'add_yours' ? { respondsTo: { overlayId: sticker.overlayId } } : {}),
    ...(overlays.length ? { overlays } : {}),
  };
  if (post) {
    if (!post.id || post.metadata?.visibility !== 'public' || media || sticker) return;
    return {
      kind: 'post',
      sharedPostId: post.id,
      background,
      backgroundEnd,
      audience,
      ...attachment,
    };
  }
  if (media) {
    if (!isFileId(mediaId)) return;
    return {
      kind: media.kind,
      mediaId,
      text: text || undefined,
      fit: media.fit,
      width: media.width,
      height: media.height,
      duration: media.duration,
      audience,
      ...attachment,
    };
  }
  if (text || overlays.length) {
    return {
      kind: 'text',
      ...(text && !overlays.some((entry) => entry.question?.answer) ? { text } : {}),
      background,
      backgroundEnd,
      audience,
      ...attachment,
    };
  }
}
