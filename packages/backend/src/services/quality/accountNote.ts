/**
 * AN ACCOUNT'S NOTE: what its recent original public posts look like, as counts.
 * It is evidence about the account, never a verdict on one of its posts: a post
 * is still judged by its own shape ({@link judgePost}), and an account with too
 * few originals to read has no note at all.
 *
 * Native and fediverse accounts are read alike. Pure.
 */

import { addToImageHistory, isImageFarmHistory, type AuthorImageHistory } from './imageHistory';
import { judgePost } from './judge';
import type { PostShape } from './postShape';

export interface AccountReading extends AuthorImageHistory {
  /** How many of the sampled posts the judge rejects, knowing the history above. */
  junk: number;
}

export function assessAccount(originals: readonly PostShape[]): AccountReading {
  const history: AuthorImageHistory = { sample: 0, shortCaptionImages: 0 };
  for (const post of originals) addToImageHistory(history, post);
  const junk = originals.filter(
    (post) => judgePost(post, { imageHistory: history }).verdict === 'junk',
  ).length;
  return { ...history, junk };
}

export interface HeldNote extends AccountReading {
  revision: number;
  reviewedAt: Date;
}

/**
 * Whether a new reading is worth a write over the note held. An account that
 * posts changes its counts all day, so they are rewritten at most every
 * `rewriteAfterMs`; a change of the judged outcome (farm or not) or of the rules
 * is written at once, and a note due for review is renewed even when nothing
 * moved.
 */
export function noteNeedsWrite(
  held: HeldNote | undefined,
  reading: AccountReading,
  context: { revision: number; now: number; rewriteAfterMs: number; renewAfterMs: number },
): boolean {
  if (!held || held.revision !== context.revision) return true;
  if (isImageFarmHistory(held) !== isImageFarmHistory(reading)) return true;
  const age = context.now - held.reviewedAt.getTime();
  if (age >= context.renewAfterMs) return true;
  if (age < context.rewriteAfterMs) return false;
  return (
    held.sample !== reading.sample ||
    held.shortCaptionImages !== reading.shortCaptionImages ||
    held.junk !== reading.junk
  );
}
