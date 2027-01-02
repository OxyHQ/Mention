import type { StoryStickerChipKind } from '@oxy.so/bloom/chat-people';
import type { StoryLayerKind } from '@mention/shared-types/story';

export const chips = [
  'location',
  'mention',
  'music',
  'photo',
  'gif',
  'addYours',
  'frames',
  'reveal',
  'addYoursMusic',
  'question',
  'avatar',
  'addYoursTemplate',
  'emoji',
  'poll',
  'link',
  'slider',
  'hashtag',
  'countdown',
] as const satisfies readonly StoryStickerChipKind[];

export type StickerPage = 'chips' | 'stickers' | Exclude<StoryStickerChipKind, 'photo' | 'avatar'>;

export function kindFor(chip: StoryStickerChipKind): StoryLayerKind {
  if (chip === 'addYours' || chip === 'addYoursMusic' || chip === 'addYoursTemplate')
    return 'add_yours';
  return chip === 'frames' ? 'photo' : chip;
}

export function stickerTitle(page: StickerPage | StoryStickerChipKind) {
  if (page === 'chips' || page === 'stickers') return 'stories.create.stickers';
  const title =
    page === 'question' ? 'questions' : page === 'addYoursTemplate' ? 'addYoursTemplates' : page;
  return `stories.create.sticker.${title}` as const;
}
