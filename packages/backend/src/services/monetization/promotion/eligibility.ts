/** Shared purchase and delivery rules for public, original, classified posts. */

import { protectionsFor, type AgeBand } from '@oxy.so/contracts';
import { PostType, PostVisibility, isRepostType } from '@mention/shared-types';
import { type FeedSafetyPostShape, requiresContentWarning } from '../../../mtn/feed/feedSafety';
import { type ExcludedCategory, excludedCategory } from './contentExclusions';

/** The reasons a post cannot be boosted. Stable strings: clients map them to copy. */
export type BoostIneligibility =
  | 'film-license'
  | 'room-license'
  | 'not-original'
  | 'not-public'
  | 'not-published'
  | 'content-restricted'
  | 'category-excluded'
  | 'political-content'
  | 'reported'
  | 'others-boost-disabled'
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
  repostOf?: string | null;
  boostOf?: string | null;
  /** The Stage-A/B classification: its status and topics. */
  postClassification?: FeedSafetyPostShape['postClassification'] & {
    status?: string;
    topics?: string[];
  };
  /** The language renditions of the body. */
  content?: { variants?: ReadonlyArray<{ text?: string | null }> } | null;
}

/** Facts about the contributor and the world that are not on the post. */
export interface BoostContext {
  /** The payer is a minor or their age is unknown. */
  buyerIsProtected: boolean;
  /** The author keeps posts inside their audience (non-public profile). */
  authorAudienceClosed: boolean;
}

/** What the post itself must be, whoever pays: original, public, published, and nothing the feed keeps out of discovery. */
export function postRestrictions(post: PromotablePost): BoostIneligibility[] {
  const reasons: BoostIneligibility[] = [];
  if (
    !post.oxyUserId ||
    isRepostType(post.type) ||
    post.type === PostType.QUOTE ||
    post.isReply ||
    post.quoteOf ||
    post.repostOf ||
    post.boostOf
  ) {
    reasons.push('not-original');
  }
  if (post.visibility !== PostVisibility.PUBLIC) reasons.push('not-public');
  if (post.status !== 'published') reasons.push('not-published');
  if (requiresContentWarning(post)) reasons.push('content-restricted');
  const status = post.postClassification?.status;
  if (status !== 'baseline' && status !== 'classified') reasons.push('not-classified');
  const category = excludedPostCategory(post);
  if (category) reasons.push(category === 'politics' ? 'political-content' : 'category-excluded');
  return reasons;
}

/** Add the buyer age and author audience checks to the post policy. */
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
    topics: post.postClassification?.topics,
    hashtags: [...(post.hashtags ?? []), ...(post.postClassification?.hashtagsNorm ?? [])],
    texts: (post.content?.variants ?? []).map((variant) => variant.text ?? ''),
  });
}

/** Only a known adult on Oxy's standard feed profile can buy or receive paid reach. */
export function allowsPaidPromotion(ageBand: AgeBand | undefined): boolean {
  return ageBand === 'adult' && protectionsFor(ageBand).feedProfile !== 'protected';
}
