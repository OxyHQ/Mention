import { createHash, randomUUID } from 'node:crypto';
import { MtnConfig } from '../../../config';
import {
  applyPayment,
  createPendingContribution,
  findBoostCheckout,
  listPendingPayments,
  listPendingWithdrawals,
  notePaymentPoll,
  noteWithdrawalPoll,
  reserveWithdrawal,
  saveWithdrawalState,
} from '../../../db/promotions/potRepository';
import { logger } from '../../../utils/logger';
import { inspectBoost } from './boostPot';
import {
  type BoostCheckoutGateway,
  type BoostCheckoutSession,
  boostRefundAmount,
  type BoostWithdrawal,
  BoostCheckoutError,
} from './checkoutGateway';
import type { BoostIneligibility } from './eligibility';

export type ContributionResult =
  | {
      ok: true;
      contribution: { id: string; postId: string; status: string };
      checkout?: BoostCheckoutSession;
    }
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
    requestId?: string;
  },
  gateway: BoostCheckoutGateway,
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
    checkoutKey: input.requestId
      ? createHash('sha256')
          .update(JSON.stringify([input.contributorOxyUserId, input.postId, input.requestId]))
          .digest('hex')
      : randomUUID(),
  });
  if (!contribution) return { ok: false, reason: 'post-not-found' };
  if (
    !contribution.checkoutKey ||
    contribution.amountMinor !== amountMinor ||
    contribution.termsVersion !== review.termsVersion
  ) {
    return { ok: false, reason: 'payment_pending' };
  }
  const paidContribution = {
    id: contribution.id,
    postId: input.postId,
    status: 'paid',
  };
  if (contribution.status === 'paid') return { ok: true, contribution: paidContribution };
  if (contribution.status === 'canceled') return { ok: false, reason: 'CHECKOUT_REVIEW_CHANGED' };

  const payment = await gateway.start(input.contributorOxyUserId, {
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
  if (!(await applyPayment(contribution.id, payment))) {
    return { ok: false, reason: 'payment_unavailable' };
  }
  if (payment.state === 'closed') return { ok: false, reason: 'CHECKOUT_REVIEW_CHANGED' };
  return {
    ok: true,
    contribution: {
      id: contribution.id,
      postId: input.postId,
      status: payment.state === 'fulfilled' ? 'paid' : 'pending_payment',
    },
    checkout: payment.state === 'pending' ? payment.checkout : undefined,
  };
}

async function submitWithdrawal(
  gateway: BoostCheckoutGateway,
  payer: string,
  id: string,
  withdrawal: BoostWithdrawal,
): Promise<void> {
  const order = await findBoostCheckout(payer, withdrawal.operationKey);
  const total = order?.amountMinor;
  if (!total) throw new BoostCheckoutError('WITHDRAWAL_UNAVAILABLE');
  const expectedRefund = boostRefundAmount(
    order.checkoutContext?.funding?.checkoutAmountMinorUnits ?? total,
    total,
    withdrawal.undeliveredAmountMicros,
  );
  const response = await gateway.withdraw(payer, withdrawal);
  if (
    response.operationKey !== withdrawal.operationKey ||
    response.withdrawalId !== withdrawal.withdrawalId ||
    Date.parse(response.requestedAt) !== Date.parse(withdrawal.requestedAt) ||
    response.currency !== 'EUR' ||
    response.refundAmountMinorUnits !== expectedRefund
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
      const key = operationKey ?? checkoutKey;
      // The persisted idempotency key identifies both funding legs. Poll it even
      // when the original POST response was lost. Replay only an unknown order.
      const payment = await gateway.read(accountId, key).catch((error: unknown) => {
        if (
          operationKey ||
          !(error instanceof BoostCheckoutError) ||
          error.code !== 'CHECKOUT_NOT_FOUND'
        ) {
          throw error;
        }
        return gateway.start(accountId, {
          postId,
          amount: amountMinor / 100,
          currency: 'EUR',
          political: false,
          idempotencyKey: key,
          review: {
            immediateStart: true,
            termsVersion,
            amountMinorUnits: amountMinor,
            currency: 'EUR',
          },
        });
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
    } finally {
      await noteWithdrawalPoll(id);
    }
  }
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
