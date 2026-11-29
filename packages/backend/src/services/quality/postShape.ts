/**
 * The SHAPE of a post, and the rules that read it. Pure: text and media facts
 * in, a yes or no out. Nothing here reads what a post is about. {@link judgePost}
 * (`./judge`) turns these into a verdict.
 *
 * "Own letters" are the letters an author wrote themselves, after links,
 * hashtags and mentions are removed. Thresholds live in
 * `MtnConfig.feed.recommendationQuality`.
 */

import { MtnConfig } from '@mention/shared-types';
import { scanTextEntities, type TextEntity } from '@mention/shared-types/textEntities';

/**
 * Longer bodies are never judged short, so a history read can stop here instead
 * of transferring a long post to count its first forty letters.
 */
export const SHAPE_BODY_LIMIT = 1000;

const NOT_OWN_TEXT = {
  kinds: [
    'url',
    'mentionPlaceholder',
    'mentionDisplay',
    'federatedHandle',
    'bareHandle',
    'hashtag',
  ],
} as const;

const LETTER = /\p{L}/gu;
/** A run of letters long enough to be a word of prose. */
const PROSE_WORD = /(?:\p{L}\p{M}*){3,}/gu;
/**
 * Scripts the length thresholds do not carry over to, and were never measured on:
 * a whole Han, kana or Hangul sentence has far fewer than forty letters, a Korean
 * word is often two, and the unspaced Southeast Asian scripts have no word
 * boundaries to count. A rule that measures length abstains on them.
 */
const UNMEASURED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** What the shape rules need to know about a post. */
export interface PostShape {
  /** The primary body. */
  body: string;
  /** A link post's headline, which is the author's text as much as the body. */
  title?: string;
  /** Carries a poll, article, event, room or podcast: more than a captioned image. */
  structured: boolean;
  hasImage: boolean;
  /** A video or a GIF. */
  hasVideo: boolean;
}

function without(text: string, entities: readonly TextEntity[]): string {
  let result = '';
  let from = 0;
  for (const entity of entities) {
    result += `${text.slice(from, entity.start)} `;
    from = entity.end;
  }
  return result + text.slice(from);
}

/** The body without links, hashtags and mentions. */
export function ownText(body: string): string {
  return without(body, scanTextEntities(body, NOT_OWN_TEXT)).trim();
}

export function countLetters(text: string): number {
  return text.match(LETTER)?.length ?? 0;
}

/** An image with next to no words of the author's own. Judged only with history. */
export function isShortCaptionImage(shape: PostShape): boolean {
  if (!shape.hasImage || shape.hasVideo || shape.structured) return false;
  if (shape.body.length > SHAPE_BODY_LIMIT) return false;
  const own = `${ownText(shape.body)} ${shape.title ? ownText(shape.title) : ''}`;
  if (UNMEASURED_SCRIPT.test(own)) return false;
  return countLetters(own) <= MtnConfig.feed.recommendationQuality.imageFarm.maxOwnLetters;
}

export function isHashtagStuffed(body: string): boolean {
  const { minHashtags, hashtagWeight } = MtnConfig.feed.recommendationQuality.hashtagStuffing;
  const hashtags = scanTextEntities(body, NOT_OWN_TEXT).filter(
    (entity) => entity.kind === 'hashtag',
  ).length;
  if (hashtags < minHashtags) return false;
  const own = ownText(body);
  if (UNMEASURED_SCRIPT.test(own)) return false;
  return hashtags * hashtagWeight >= (own.match(PROSE_WORD)?.length ?? 0);
}

export function hasBrokenBody(body: string): boolean {
  const lower = body.toLowerCase();
  return MtnConfig.feed.recommendationQuality.brokenBodyMarkers.some((marker) =>
    lower.includes(marker),
  );
}
