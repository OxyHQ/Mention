/**
 * Whether a post may receive a paid Boost, and if not, why.
 *
 * Pure: the caller supplies the facts it already loaded, so every rule is one
 * line a test can hold. The rules follow what a paid distribution must never
 * be able to buy:
 *  - an ORIGINAL, public post (not a repost, a quote or a reply: paying for those would spend
 *    money on someone else's words). Anyone may add to the pot of such a post: the author's
 *    consent is not needed, since more reach harms no one;
 *  - nothing the feed itself keeps out of discovery (sensitive, NSFW, or
 *    behind a content warning) — payment does not widen a gate;
 *  - nothing from an account that keeps its posts inside an audience;
 *  - no account under the protected age profile, which never sees ranked feeds
 *    and so is never a contributor either (oxy ADR 0068);
 *  - nothing about politics, gambling and casinos or animal sales, which Oxy does not sell reach for
 *    (see contentExclusions.ts), and nothing whose classification has not run yet, since a post that
 *    cannot be judged is refused rather than guessed.
 */

import { PostType, PostVisibility, isRepostType } from '@mention/shared-types';
import { type FeedSafetyPostShape, requiresContentWarning } from '../../../mtn/feed/feedSafety';
import { type ExcludedCategory, excludedCategory } from './contentExclusions';

/** The reasons a post cannot be boosted. Stable strings: clients map them to copy. */
export type BoostIneligibility =
  | 'not-original'
  | 'not-public'
  | 'not-published'
  | 'content-restricted'
  | 'category-excluded'
  | 'not-classified'
  | 'audience-closed'
  | 'buyer-protected';

/** The fields of a post the rules read. */
export interface PromotablePost extends FeedSafetyPostShape {
  /** Nullable on a raw federated insert; an absent author is nobody's own post. */
  oxyUserId: string | null;
  type: string;
  isReply?: boolean | null;
  visibility: string;
  status: string;
  quoteOf?: string | null;
  boostOf?: string | null;
  /** The Stage-A/B classification: its status and topics. */
  classification?: { status?: string; topics?: string[]; hashtagsNorm?: string[] } | null;
  /** The language renditions of the body. */
  content?: { variants?: ReadonlyArray<{ text?: string | null }> } | null;
}

/** Facts about the contributor and the world that are not on the post. */
export interface BoostContext {
  /** The contributor's feed profile is `protected` (a minor). */
  buyerIsProtected: boolean;
  /** The author keeps posts inside their audience (non-public profile). */
  authorAudienceClosed: boolean;
}

/** What the post itself must be, whoever pays: original, public, published, and nothing the feed keeps out of discovery. */
function postRestrictions(post: PromotablePost): BoostIneligibility[] {
  const reasons: BoostIneligibility[] = [];
  if (
    isRepostType(post.type) ||
    post.type === PostType.QUOTE ||
    post.isReply ||
    post.quoteOf ||
    post.boostOf
  ) {
    reasons.push('not-original');
  }
  if (post.visibility !== PostVisibility.PUBLIC) reasons.push('not-public');
  if (post.status !== 'published') reasons.push('not-published');
  if (requiresContentWarning(post)) reasons.push('content-restricted');
  if (post.classification?.status === 'pending') reasons.push('not-classified');
  if (excludedPostCategory(post) !== null) reasons.push('category-excluded');
  return reasons;
}

/**
 * Whether anyone may add to the post's pot. The author's consent is not needed (owner's rule:
 * more reach for a post harms no one), so the owner and open-promotion rules do not apply;
 * every rule about the post itself and about the contributor does.
 */
export function boostIneligibility(
  post: PromotablePost,
  context: BoostContext,
): BoostIneligibility[] {
  const reasons = postRestrictions(post);
  if (context.authorAudienceClosed) reasons.push('audience-closed');
  if (context.buyerIsProtected) reasons.push('buyer-protected');
  return reasons;
}

/** The category a promotable post is refused for, if any. */
export function excludedPostCategory(post: PromotablePost): ExcludedCategory | null {
  return excludedCategory({
    topics: post.classification?.topics,
    hashtags: [...(post.hashtags ?? []), ...(post.classification?.hashtagsNorm ?? [])],
    texts: (post.content?.variants ?? []).map((variant) => variant.text ?? ''),
  });
}
