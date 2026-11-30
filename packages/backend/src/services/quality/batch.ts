/**
 * The judge over posts read together (an outbox page, a feed read), for an
 * import: each author's image history is counted from the set itself, from their
 * own posts that are not replies. A set with too few of them leaves the history
 * unknown, and unknown rejects nothing.
 *
 * Pure.
 */

import { MtnConfig } from '@mention/shared-types';
import { addToImageHistory, type AuthorImageHistory } from './imageHistory';
import { judgePost, type QualityPost, type QualityVerdict } from './judge';

export interface BatchPost {
  /** Whose post it is: the key its author's history is counted under. */
  authorKey: string;
  isReply: boolean;
  /** `undefined` for a post whose reading failed. */
  post: QualityPost | undefined;
}

/**
 * One verdict per post, in order; `undefined` for one that was not read. A
 * `known` history stands in for an author the set shows too few originals of.
 */
export function judgeBatch(
  items: readonly BatchPost[],
  known?: ReadonlyMap<string, AuthorImageHistory>,
): Array<QualityVerdict | undefined> {
  const { sampleSize, minSample } = MtnConfig.feed.recommendationQuality.imageFarm;
  const histories = new Map<string, AuthorImageHistory>();
  for (const { authorKey, isReply, post } of items) {
    if (!post || isReply) continue;
    const history = histories.get(authorKey) ?? { sample: 0, shortCaptionImages: 0 };
    if (history.sample >= sampleSize) continue;
    addToImageHistory(history, post);
    histories.set(authorKey, history);
  }
  const historyOf = (authorKey: string) => {
    const seen = histories.get(authorKey);
    return seen && seen.sample >= minSample ? seen : (known?.get(authorKey) ?? seen);
  };
  return items.map(
    ({ authorKey, post }) => post && judgePost(post, { imageHistory: historyOf(authorKey) }),
  );
}
