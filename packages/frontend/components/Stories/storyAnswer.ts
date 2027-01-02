import { MAX_STORY_ANSWER_LENGTH } from '@mention/shared-types/story';

export function acceptsStoryAnswer(text: string) {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_STORY_ANSWER_LENGTH;
}
