/**
 * The account half of the image-farm rule: how much of an account's recent
 * original output is short-captioned images. It keeps an artist who also writes
 * from being judged by one wordless picture.
 *
 * Pure. Each caller gathers the posts its own way: recommendation reads them
 * (`mtn/feed/recommendation/authorImageHistory.ts`), import counts the notes it
 * already holds (`connectors/activitypub/importAdmission.ts`).
 */

import { MtnConfig } from '@mention/shared-types';
import { isShortCaptionImage, type PostShape } from './postShape';

export interface AuthorImageHistory {
  /** Recent original (not reply, not repost) posts looked at. */
  sample: number;
  /** How many of them are short-captioned images. */
  shortCaptionImages: number;
}

/** Count one more of the account's recent original posts. */
export function addToImageHistory(history: AuthorImageHistory, post: PostShape): void {
  history.sample += 1;
  if (isShortCaptionImage(post)) history.shortCaptionImages += 1;
}

/** Whether this history makes the account an image farm. Unknown is never one. */
export function isImageFarmHistory(history: AuthorImageHistory | undefined): boolean {
  const { minSample, minShare } = MtnConfig.feed.recommendationQuality.imageFarm;
  if (!history || history.sample < minSample) return false;
  return history.shortCaptionImages / history.sample >= minShare;
}
