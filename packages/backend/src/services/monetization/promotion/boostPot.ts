import type { HydratedPost } from '@mention/shared-types';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb } from '../../../db/postgres';
import { mutes } from '../../../db/schema/engagement';
import { postBoostAds } from '../../../db/schema/promotions';
import { encodeChronoCursor, type ChronoAnchor } from '../../../utils/chronoCursor';
import { getBlockedUserIds, type OxyClient } from '../../../utils/privacyHelpers';
import { findPromotionReceipt, whyPromotion } from './impressions';
import { listBoosters, resolvePayers } from './transparency';
import { MtnConfig } from '../../../config';
import { loadPostRecord, loadPostRecords } from '../../../db/posts/postRepository';
import type { PostRecord } from '../../../db/posts/postRecord';
import { logger } from '../../../utils/logger';
import {
  applyPayment,
  type BoostPayment,
  createPendingContribution,
  getPotBalances,
  hasBoostBlockingReport,
  hasRemovableBoost,
  listWithdrawableContributions,
  reserveWithdrawal,
  listPromotableRecords,
  listWithdrawablePostIds,
  listPendingPayments,
  listPendingWithdrawals,
  notePaymentPoll,
  saveWithdrawalState,
} from '../../../db/promotions/potRepository';
import { loadUserSettings } from '../../../db/userProfile/userSettingsRepository';
import type { BoostWithdrawal } from '../../../db/promotions/potRepository';
import { accountsWithClosedAudience } from '../../../db/userProfile/profileAudience';
import { boostIneligibility, postRestrictions, type BoostIneligibility } from './eligibility';

/** Oxy's payer-bound, one-time checkout and authoritative payment status. */
export interface BoostCheckoutGateway {
  readReview(accountId: string): Promise<{
    termsVersion: string;
    currency: 'EUR';
    minAmountMinorUnits: number;
    maxAmountMinorUnits: number;
  }>;
  start(input: {
    accountId: string;
    postId: string;
    amount: number;
    currency: 'EUR';
    political: false;
    idempotencyKey: string;
    review: {
      immediateStart: true;
      termsVersion: string;
      amountMinorUnits: number;
      currency: 'EUR';
    };
  }): Promise<BoostPayment>;
  read(accountId: string, operationKey: string): Promise<BoostPayment>;
  withdraw(
    accountId: string,
    input: BoostWithdrawal,
  ): Promise<{
    operationKey: string;
    withdrawalId: string;
    requestedAt: string;
    state: 'pending' | 'refunded' | 'manual_review';
  }>;
}

export {
  cancelPendingContribution as cancelContribution,
  recordBoostDecision,
  removeBoostByAuthor,
  pauseDelivery as pauseBoostForReportedPost,
} from '../../../db/promotions/potRepository';

export const euroBalance = (micros: number) => ({
  currency: 'EUR',
  amount: micros / 1_000_000,
});

async function inspectBoost(postId: string, buyer: string, buyerIsProtected: boolean) {
  const post = await loadPostRecord(postId);
  if (!post) return null;
  const [closed, reported, authorSettings] = await Promise.all([
    accountsWithClosedAudience(post.oxyUserId ? [post.oxyUserId] : []),
    hasBoostBlockingReport(postId),
    post.oxyUserId && post.oxyUserId !== buyer ? loadUserSettings(post.oxyUserId) : undefined,
  ]);
  const reasons = boostIneligibility(post, {
    buyerIsProtected,
    authorAudienceClosed: closed.has(post.oxyUserId ?? ''),
  });
  if (reported) reasons.push('reported');
  if (authorSettings?.privacy.allowBoostsFromOthers === false)
    reasons.push('others-boost-disabled');
  return { post, reasons };
}

export async function boostPotView(postId: string, buyer: string, buyerIsProtected: boolean) {
  const inspected = await inspectBoost(postId, buyer, buyerIsProtected);
  if (!inspected) return null;
  const { post, reasons } = inspected;
  const balances = await getPotBalances([postId]);
  const remaining = euroBalance(balances.get(postId) ?? 0);
  return {
    enabled: true,
    canRemove: post.oxyUserId === buyer && (await hasRemovableBoost(postId)),
    eligible: reasons.length === 0,
    ineligibleReasons: reasons,
    minimum: MtnConfig.promotion.minimumContribution,
    remaining,
    ...(remaining.amount > 0 ? { activeBoost: { remaining } } : {}),
  };
}

export type ContributionResult =
  | { ok: true; contribution: { id: string; postId: string; status: string }; checkoutUrl?: string }
  | {
      ok: false;
      reason:
        | 'post-not-found'
        | 'payment_unavailable'
        | 'invalid-amount'
        | 'CHECKOUT_REVIEW_CHANGED'
        | 'payment_pending';
    }
  | { ok: false; reason: 'ineligible'; reasons: BoostIneligibility[] };

export async function startContribution(
  input: {
    contributorOxyUserId: string;
    contributorIsProtected: boolean;
    postId: string;
    amount: number;
    currency: string;
    political: false;
    immediateStartAcknowledged: true;
    termsVersion?: string;
  },
  gateway?: BoostCheckoutGateway,
): Promise<ContributionResult> {
  const inspected = await inspectBoost(
    input.postId,
    input.contributorOxyUserId,
    input.contributorIsProtected,
  );
  if (!inspected) return { ok: false, reason: 'post-not-found' };
  const { post, reasons } = inspected;
  if (!post.oxyUserId || reasons.length) return { ok: false, reason: 'ineligible', reasons };

  const amountMinor = Math.round(input.amount * 100);
  if (
    input.currency !== 'EUR' ||
    input.amount !== amountMinor / 100 ||
    input.amount < MtnConfig.promotion.minimumContribution.amount ||
    input.amount > 500
  ) {
    return { ok: false, reason: 'invalid-amount' };
  }
  if (!gateway) return { ok: false, reason: 'payment_unavailable' };
  const review = await gateway.readReview(input.contributorOxyUserId);
  if (amountMinor < review.minAmountMinorUnits || amountMinor > review.maxAmountMinorUnits) {
    return { ok: false, reason: 'invalid-amount' };
  }
  if (!input.termsVersion || input.termsVersion !== review.termsVersion) {
    return { ok: false, reason: 'CHECKOUT_REVIEW_CHANGED' };
  }

  const contribution = await createPendingContribution({
    postId: input.postId,
    contributorOxyUserId: input.contributorOxyUserId,
    amountMinor,
    authorOxyUserId: post.oxyUserId,
    termsVersion: review.termsVersion,
    checkoutKey: randomUUID(),
  });
  if (!contribution) return { ok: false, reason: 'post-not-found' };
  if (
    !contribution.checkoutKey ||
    contribution.amountMinor !== amountMinor ||
    contribution.termsVersion !== review.termsVersion
  ) {
    return { ok: false, reason: 'payment_pending' };
  }
  const payment = await gateway.start({
    accountId: input.contributorOxyUserId,
    postId: input.postId,
    amount: input.amount,
    currency: 'EUR',
    political: input.political,
    idempotencyKey: contribution.checkoutKey,
    review: {
      immediateStart: input.immediateStartAcknowledged,
      termsVersion: review.termsVersion,
      amountMinorUnits: amountMinor,
      currency: 'EUR',
    },
  });
  if (!(await applyPayment(contribution.id, payment)) || payment.state === 'closed') {
    return { ok: false, reason: 'payment_unavailable' };
  }
  return {
    ok: true,
    contribution: {
      id: contribution.id,
      postId: input.postId,
      status: payment.state === 'fulfilled' ? 'paid' : 'pending_payment',
    },
    checkoutUrl: payment.checkoutUrl,
  };
}

/** One balance lookup per hydrated page, after ordinary post access has been checked. */
export async function attachPromotionBalances(
  posts: HydratedPost[],
  viewer: string,
  records?: readonly PostRecord[],
): Promise<void> {
  if (!MtnConfig.promotion.enabled || !posts.length) return;
  try {
    const ids = posts.map((post) => post.id);
    const [current, allowed, withdrawableIds] = await Promise.all([
      records ?? loadPostRecords(ids),
      listPromotableRecords(ids),
      listWithdrawablePostIds(ids, viewer),
    ]);
    const eligible = new Set(
      current
        .filter((post) => allowed.has(post.id) && postRestrictions(post).length === 0)
        .map((post) => post.id),
    );
    const balances = await getPotBalances([...eligible]);
    for (const id of withdrawableIds) eligible.add(id);
    for (const post of posts) {
      if (eligible.has(post.id)) post.promotionBalance = euroBalance(balances.get(post.id) ?? 0);
    }
  } catch (error) {
    logger.warn('Failed to show post boost balances', { error });
  }
}

async function submitWithdrawal(
  gateway: BoostCheckoutGateway,
  payer: string,
  id: string,
  withdrawal: BoostWithdrawal,
): Promise<void> {
  const response = await gateway.withdraw(payer, withdrawal);
  if (
    response.operationKey !== withdrawal.operationKey ||
    response.withdrawalId !== withdrawal.withdrawalId ||
    Date.parse(response.requestedAt) !== Date.parse(withdrawal.requestedAt)
  ) {
    throw new Error('Boost withdrawal attribution differs');
  }
  await saveWithdrawalState(id, response.state);
}

export async function recoverBoostPayments(gateway: BoostCheckoutGateway): Promise<void> {
  const [contributions, withdrawals] = await Promise.all([
    listPendingPayments(),
    listPendingWithdrawals(),
  ]);
  for (const contribution of contributions) {
    const {
      id,
      contributorOxyUserId: accountId,
      postId,
      amountMinor,
      termsVersion,
      operationKey,
      checkoutKey,
    } = contribution;
    if (
      !amountMinor ||
      !termsVersion ||
      !checkoutKey ||
      contribution.immediateStartAcknowledged !== true
    )
      continue;
    try {
      const payment = operationKey
        ? await gateway.read(accountId, operationKey)
        : await gateway.start({
            accountId,
            postId,
            amount: amountMinor / 100,
            currency: 'EUR',
            political: false,
            idempotencyKey: checkoutKey,
            review: {
              immediateStart: true,
              termsVersion,
              amountMinorUnits: amountMinor,
              currency: 'EUR',
            },
          });
      if (!(await applyPayment(id, payment))) await notePaymentPoll(id);
    } catch (error) {
      await notePaymentPoll(id);
      logger.warn('Boost payment reconciliation deferred', { error });
    }
  }
  for (const {
    id,
    payer,
    operationKey,
    withdrawalId,
    undeliveredAmountMicros,
    requestedAt,
  } of withdrawals) {
    if (!payer || !operationKey || !withdrawalId || !undeliveredAmountMicros || !requestedAt)
      continue;
    try {
      await submitWithdrawal(gateway, payer, id, {
        operationKey,
        withdrawalId,
        undeliveredAmountMicros,
        requestedAt: requestedAt.toISOString(),
      });
    } catch (error) {
      logger.warn('Boost withdrawal reconciliation deferred', { error });
    }
  }
}

export async function listPayerWithdrawals(
  payer: string,
  cursor: ChronoAnchor | undefined,
  postId?: string,
) {
  const { items, hasMore } = await listWithdrawableContributions(postId, payer, cursor);
  const last = items.at(-1);
  return {
    withdrawableContributions: items,
    withdrawalsNextCursor:
      hasMore && last ? encodeChronoCursor(last.contributedAt, last.id) : undefined,
  };
}

export async function listVisibleBoosters(
  postId: string,
  viewer: string,
  client: OxyClient | undefined,
  cursor: ChronoAnchor | undefined,
) {
  const [blocked, muted] = await Promise.all([
    getBlockedUserIds(client, viewer),
    getDb().select({ id: mutes.mutedId }).from(mutes).where(eq(mutes.userId, viewer)),
  ]);
  return listBoosters(postId, new Set([...blocked, ...muted.map(({ id }) => id)]), cursor);
}

export async function beginWithdrawal(gateway: BoostCheckoutGateway, payer: string, id: string) {
  const withdrawal = await reserveWithdrawal(id, payer, randomUUID());
  if (!withdrawal) return null;
  try {
    await submitWithdrawal(gateway, payer, id, withdrawal);
  } catch (error) {
    logger.warn('Boost withdrawal queued for billing retry', { error });
  }
  return { withdrawalId: withdrawal.withdrawalId };
}

export async function getWhyPromotion(postId: string, viewer: string) {
  const [adId, settings] = await Promise.all([
    findPromotionReceipt(viewer, postId),
    loadUserSettings(viewer),
  ]);
  if (!adId || settings?.privacy.hideBoostedPosts) return null;
  const [ad] = await getDb().select().from(postBoostAds).where(eq(postBoostAds.id, adId));
  if (
    ad?.status !== 'active' ||
    ad.postId !== postId ||
    ad.endsAt <= new Date() ||
    !ad.payerOxyUserId
  ) {
    return null;
  }
  const inspected = await inspectBoost(postId, ad.payerOxyUserId, false);
  if (!inspected || inspected.reasons.length) return null;
  const payer = (await resolvePayers([ad.payerOxyUserId])).get(ad.payerOxyUserId);
  if (!payer) return null;
  return {
    ...whyPromotion,
    payer: { oxyUserId: payer.oxyUserId, handle: payer.handle, displayName: payer.displayName },
  };
}
