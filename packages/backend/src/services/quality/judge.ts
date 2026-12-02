/**
 * THE QUALITY JUDGE: whether a post is junk, from its shape and what is known
 * about its account. One judge for every consumer, so import, recommendation
 * and whatever comes next cannot disagree about what junk is.
 *
 * Its rules:
 *  - It reads form, never subject or viewpoint. Topics, hashtag names, languages
 *    and engagement are not inputs.
 *  - Length alone never rejects: a short post is a post.
 *  - A picture or a video does not need words.
 *  - Unknown is never a verdict. A rule whose evidence the caller did not supply
 *    does not fire, so a consumer applies exactly the rules it has evidence for.
 *
 * Pure: no I/O.
 */

import { MtnConfig } from '@mention/shared-types';
import { scanTextEntities } from '@mention/shared-types/textEntities';
import { detectLowEffort } from '../moderation/contentClassification/lowEffort';
import { SPAM_QUALITY_CONFIG } from '../moderation/contentClassification/spamQuality';
import { isImageFarmHistory, type AuthorImageHistory } from './imageHistory';
import {
  hasBrokenBody,
  isHashtagStuffed,
  isShortCaptionImage,
  ownText,
  type PostShape,
} from './postShape';

export type JunkReason =
  /** A scrape that failed. */
  | 'broken_body'
  /** More tags than prose. */
  | 'hashtag_stuffing'
  /** A recycled text card or meme: a short-captioned image from an account that posts little else. */
  | 'image_farm'
  /** Spam beyond reasonable doubt. */
  | 'confident_spam'
  /** No picture, nothing attached and no word: empty, emoji only, tags only or a bare link. */
  | 'no_content';

export interface QualityPost extends PostShape {
  /** Probability of spam, 0..1, from the deterministic or the AI classifier. */
  spamScore?: number;
  /**
   * Whether there is something to read or open besides the body, the title and
   * the media: a quoted post, a shared link, a content warning, a file.
   */
  hasOtherContent?: boolean;
}

export interface QualityAccount {
  imageHistory?: AuthorImageHistory;
}

export interface QualityVerdict {
  verdict: 'keep' | 'junk';
  /** Every rule the post breaks, the most specific first. Empty when kept. */
  reasons: readonly JunkReason[];
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * A spam score counts against the words it read. One given to a picture or a
 * poll that says nothing (no letter and no link) is a score for being silent.
 */
function isConfidentSpam(post: QualityPost): boolean {
  const { spamScore } = post;
  if (spamScore === undefined) return false;
  if (spamScore < MtnConfig.feed.discoveryGate.spamRejectThreshold) return false;
  if (!post.hasImage && !post.hasVideo && !post.structured) return true;
  return (
    !detectLowEffort(post.body, SPAM_QUALITY_CONFIG.lowEffort).isNoRealText ||
    scanTextEntities(post.body, { kinds: ['url'] }).length > 0
  );
}

function hasNoContent(post: QualityPost): boolean {
  if (post.hasOtherContent !== false) return false;
  if (post.hasImage || post.hasVideo || post.structured) return false;
  return !LETTER_OR_DIGIT.test(`${ownText(post.body)} ${ownText(post.title ?? '')}`);
}

/** In order of precedence: the first reason is the one a consumer counts. */
const RULES: ReadonlyArray<
  readonly [JunkReason, (post: QualityPost, account: QualityAccount) => boolean]
> = [
  ['broken_body', (post) => hasBrokenBody(post.body)],
  ['hashtag_stuffing', (post) => isHashtagStuffed(post.body)],
  [
    'image_farm',
    (post, account) => isImageFarmHistory(account.imageHistory) && isShortCaptionImage(post),
  ],
  ['confident_spam', isConfidentSpam],
  ['no_content', hasNoContent],
];

export function judgePost(post: QualityPost, account: QualityAccount = {}): QualityVerdict {
  const reasons = RULES.flatMap(([reason, applies]) => (applies(post, account) ? [reason] : []));
  return { verdict: reasons.length > 0 ? 'junk' : 'keep', reasons };
}
