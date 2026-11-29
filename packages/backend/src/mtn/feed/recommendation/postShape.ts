/**
 * The SHAPE rules a recommended post answers to. Pure: text and media facts in,
 * a verdict out. Nothing here reads what a post is about.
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
/** Scripts written without spaces, where a run of letters is not one word. */
const UNSPACED_LETTER =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;
/** Roughly how many characters of an unspaced script make one word. */
const UNSPACED_LETTERS_PER_WORD = 2;

/** What the image rule needs to know about a post. */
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

function countProseWords(text: string): number {
  const unspaced = text.match(UNSPACED_LETTER)?.length ?? 0;
  const spaced = text.replace(UNSPACED_LETTER, ' ').match(PROSE_WORD)?.length ?? 0;
  return spaced + Math.floor(unspaced / UNSPACED_LETTERS_PER_WORD);
}

/** An image with next to no words of the author's own. Judged only with history. */
export function isShortCaptionImage(shape: PostShape): boolean {
  if (!shape.hasImage || shape.hasVideo || shape.structured) return false;
  if (shape.body.length > SHAPE_BODY_LIMIT) return false;
  const letters =
    countLetters(ownText(shape.body)) + (shape.title ? countLetters(ownText(shape.title)) : 0);
  return letters <= MtnConfig.feed.recommendationQuality.imageFarm.maxOwnLetters;
}

export function isHashtagStuffed(body: string): boolean {
  const { minHashtags, hashtagWeight } = MtnConfig.feed.recommendationQuality.hashtagStuffing;
  const hashtags = scanTextEntities(body, NOT_OWN_TEXT).filter(
    (entity) => entity.kind === 'hashtag',
  ).length;
  return hashtags >= minHashtags && hashtags * hashtagWeight >= countProseWords(ownText(body));
}

export function hasBrokenBody(body: string): boolean {
  const lower = body.toLowerCase();
  return MtnConfig.feed.recommendationQuality.brokenBodyMarkers.some((marker) =>
    lower.includes(marker),
  );
}
