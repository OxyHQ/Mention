/**
 * WHAT THE STORED EVIDENCE SAYS, for every consumer alike: the judges' rows of
 * `post_quality`, account notes and jury rulings, read into two answers.
 *
 *  - Whether a post is held as junk. A jury's ruling beats a model's verdict, a
 *    model's verdict beats the rules', in both directions: a `keep` row overrules
 *    them.
 *  - How much lower an account's posts rank. A weight is never a removal: a good
 *    post of an account with a poor record still passes, further down. An account
 *    with no note and no ruling weighs 1, so a new account is judged by the post.
 *    Its short-captioned pictures never count towards it.
 *
 * Nothing here knows who is reading. Keeping a reader's own choices out of reach
 * is the caller's duty (`mtn/feed/recommendation/viewerChoice.ts`).
 *
 * Pure: no I/O.
 */

import { MtnConfig } from '@mention/shared-types';

export interface StoredVerdict {
  judge: 'rules' | 'vision';
  verdict: 'junk' | 'keep';
  reason: string | null;
  revision: number;
  judgedAt: Date;
}

/** How a jury stands against one account. */
export interface AccountRulings {
  /** A ruling against the account itself, not one of its posts. */
  whole: boolean;
  /** Distinct posts of the account a jury ruled against. */
  posts: number;
}

export interface JuryStanding {
  posts: ReadonlySet<string>;
  accounts: ReadonlyMap<string, AccountRulings>;
}

export const NO_RULINGS: JuryStanding = { posts: new Set(), accounts: new Map() };

export function juryStandingOf(
  rows: ReadonlyArray<{ postId: string | null; subjectOxyUserId: string | null }>,
): JuryStanding {
  const posts = new Set<string>();
  const byAccount = new Map<string, { whole: boolean; posts: Set<string> }>();
  for (const { postId, subjectOxyUserId } of rows) {
    if (postId) posts.add(postId);
    if (!subjectOxyUserId) continue;
    const held = byAccount.get(subjectOxyUserId) ?? { whole: false, posts: new Set<string>() };
    if (postId) held.posts.add(postId);
    else held.whole = true;
    byAccount.set(subjectOxyUserId, held);
  }
  return {
    posts,
    accounts: new Map(
      [...byAccount].map(([id, held]) => [id, { whole: held.whole, posts: held.posts.size }]),
    ),
  };
}

/** What outranks the rules for one post: a ruling or a model's verdict. */
export type Overruling = 'jury' | 'vision' | 'cleared';

export function overrulingOf(
  postId: string,
  verdicts: readonly StoredVerdict[],
  jury: JuryStanding,
  now: number,
): Overruling | undefined {
  if (jury.posts.has(postId)) return 'jury';
  const { visionRevision } = MtnConfig.feed.qualitySignals;
  const model = verdicts.find(
    (row) =>
      row.judge === 'vision' && row.revision === visionRevision && isFresh(row.judgedAt, now),
  );
  if (!model) return undefined;
  return model.verdict === 'junk' ? 'vision' : 'cleared';
}

/** The rules' stored `junk` reason for a post, if it still says something. */
export function storedRuleReason(
  verdicts: readonly StoredVerdict[],
  now: number,
): string | undefined {
  const { revision } = MtnConfig.feed.recommendationQuality;
  const row = verdicts.find(
    (held) =>
      held.judge === 'rules' &&
      held.verdict === 'junk' &&
      held.revision === revision &&
      isFresh(held.judgedAt, now),
  );
  return row?.reason ?? undefined;
}

function isFresh(judgedAt: Date, now: number): boolean {
  return now - judgedAt.getTime() < MtnConfig.feed.qualitySignals.storedVerdictMaxAgeMs;
}

/** What a note counted, as the weight reads it. */
export interface NoteCounts {
  sample: number;
  shortCaptionImages: number;
  junk: number;
}

/**
 * The junk share of an account's posts that are NOT short-captioned pictures, or
 * `undefined` when there are too few of those to read. A picture with few words
 * (a drawing, a photo, whatever script its caption is in) is judged by itself and
 * says nothing about the account's other posts, so it leaves both sides of the
 * share.
 *
 * `junk - shortCaptionImages` is exactly the junk among the other posts for an
 * image farm, whose every such picture is junk. For any other account it is at
 * most that: a picture the hashtag or broken-body rule rejected can only hide
 * junk from this share, never add to it.
 */
export function otherPostsJunkShare({
  sample,
  shortCaptionImages,
  junk,
}: NoteCounts): number | undefined {
  const others = sample - shortCaptionImages;
  if (others < MtnConfig.feed.recommendationQuality.imageFarm.minSample) return undefined;
  return Math.max(0, junk - shortCaptionImages) / others;
}

/** The rank multiplier of an account's posts, in (0, 1]. */
export function accountWeight(
  note: NoteCounts | undefined,
  rulings: AccountRulings | undefined,
): number {
  const { accountNote, accountJury } = MtnConfig.feed.qualitySignals;
  let weight = 1;
  const share = note ? otherPostsJunkShare(note) : undefined;
  if (share !== undefined && share > accountNote.fromShare) {
    weight -=
      ((share - accountNote.fromShare) / (1 - accountNote.fromShare)) *
      (1 - accountNote.weightAtAllJunk);
  }
  if (rulings && (rulings.whole || rulings.posts >= accountJury.minPosts)) {
    weight *= accountJury.weight;
  }
  return weight;
}
