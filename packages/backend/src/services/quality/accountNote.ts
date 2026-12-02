/**
 * AN ACCOUNT'S NOTE: what its recent original public posts look like, as counts.
 * It is evidence about the account, never a verdict on one of its posts: a post
 * is still judged by its own shape ({@link judgePost}), and an account with too
 * few originals to read has no note at all.
 *
 * Native and fediverse accounts are read alike. Pure.
 */

import { addToImageHistory, type AuthorImageHistory } from './imageHistory';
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
 * Whether a note is to be replaced by a new reading: there is none, it is of
 * other rules, or it has reached `renewAfterMs`. A younger one is left as it is
 * even when the account has moved on, because that is the note `enforce` would go
 * on trusting: holding it in `shadow` too is what lets a reading be compared with
 * it.
 */
export function noteIsDue(
  held: HeldNote | undefined,
  context: { revision: number; readAt: Date; renewAfterMs: number },
): boolean {
  return (
    !held ||
    held.revision !== context.revision ||
    context.readAt.getTime() - held.reviewedAt.getTime() >= context.renewAfterMs
  );
}
