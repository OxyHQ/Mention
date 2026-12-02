/**
 * The pot of a post, from a person's side (docs/boost.md): what is left to read, and adding to it.
 *
 * Anyone may add to any eligible post; the author is not asked. Starting a
 * contribution records an unpaid `pending_payment` row and nothing else: the pot
 * grows only when the payment integration confirms an invoice, so until that
 * exists no contribution can ever fund delivery.
 */

import { MtnConfig } from '@mention/shared-types';
import { loadPostRecords } from '../../../db/posts/postRepository';
import {
  type BoostContributionRow,
  cancelPendingContribution,
  createPendingContribution,
  getPotBalance,
  pauseDelivery,
} from '../../../db/promotions/potRepository';
import { accountsWithClosedAudience } from '../../../db/userProfile/profileAudience';
import { type BoostIneligibility, boostIneligibility } from './eligibility';
import { FAIR_MINOR_UNITS, fairToFiat, fiatToFairCeil } from './fairRates';

/** What the Boost button shows: the pot left, in FAIR and in the viewer's currency when a rate exists. */
export interface BoostPotView {
  postId: string;
  remainingFair: number;
  /** `null` when no rate is available for the viewer's currency (the client then shows FAIR). */
  remaining: { currency: string; amount: number } | null;
}

export async function boostPotView(postId: string, currency: string): Promise<BoostPotView> {
  const balance = await getPotBalance(postId);
  const remainingFair = balance?.remainingFair ?? 0;
  const amount = await fairToFiat(remainingFair, currency);
  return {
    postId,
    remainingFair,
    remaining: amount === null ? null : { currency, amount },
  };
}

export type ContributionResult =
  | { ok: true; contribution: BoostContributionRow }
  | { ok: false; reason: 'disabled' | 'post-not-found' | 'rates-unavailable' | 'invalid-amount' }
  | { ok: false; reason: 'below-minimum'; minimumFair: number }
  | { ok: false; reason: 'ineligible'; ineligibility: BoostIneligibility[] };

/** An amount in `currency` as FAIR minor units (rounded up), or `null` when it cannot be priced. */
async function toFair(amount: number, currency: string): Promise<number | null> {
  if (currency === 'FAIR') return Math.ceil(amount * FAIR_MINOR_UNITS);
  return fiatToFairCeil(amount, currency);
}

export async function startContribution(input: {
  contributorOxyUserId: string;
  /** The contributor's feed profile is `protected` (a minor). */
  contributorIsProtected: boolean;
  postId: string;
  /** What the person typed, in the currency they read (`FAIR` or an ISO 4217 code). */
  amount: number;
  currency: string;
}): Promise<ContributionResult> {
  if (!MtnConfig.promotion.enabled) return { ok: false, reason: 'disabled' };
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    return { ok: false, reason: 'invalid-amount' };
  }

  const [post] = await loadPostRecords([input.postId]);
  if (!post) return { ok: false, reason: 'post-not-found' };
  const closed = await accountsWithClosedAudience([post.oxyUserId ?? '']);
  const ineligibility = boostIneligibility(post, {
    buyerIsProtected: input.contributorIsProtected,
    authorAudienceClosed: closed.has(post.oxyUserId ?? ''),
  });
  if (ineligibility.length > 0) return { ok: false, reason: 'ineligible', ineligibility };

  const minimum = MtnConfig.promotion.minimumContribution;
  const [amountFair, minimumFair] = await Promise.all([
    toFair(input.amount, input.currency),
    fiatToFairCeil(minimum.amount, minimum.currency),
  ]);
  // No rate means no price: refuse rather than guess one.
  if (amountFair === null || minimumFair === null) {
    return { ok: false, reason: 'rates-unavailable' };
  }
  if (amountFair < minimumFair) return { ok: false, reason: 'below-minimum', minimumFair };

  const contribution = await createPendingContribution({
    postId: post.id,
    contributorOxyUserId: input.contributorOxyUserId,
    amountFair,
  });
  return { ok: true, contribution };
}

/** Abandon an unpaid contribution of one's own. */
export function cancelContribution(contributorOxyUserId: string, id: string): Promise<boolean> {
  return cancelPendingContribution({ id, contributorOxyUserId });
}

/** A report against a boosted post stops its delivery while the report is looked at; the money stays in the pot. */
export async function pauseBoostForReportedPost(postId: string): Promise<void> {
  await pauseDelivery(postId);
}
