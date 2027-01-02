import { createHash, randomUUID } from 'node:crypto';
import { MtnConfig } from '@mention/shared-types';
import {
  applyPayment,
  createPendingContribution,
  findBoostCheckout,
  findBoostCheckoutForEvent,
  findBoostWithdrawalForEvent,
  listBoostWithdrawalDispatches,
  noteWithdrawalDispatch,
  reserveWithdrawal,
  saveWithdrawalState,
} from '../../../db/promotions/potRepository';
import { getRuntimeSocketServer } from '../../../runtime/socketServer';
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

function emitBoostCheckout(
  payer: string,
  postId: string,
  contributionId: string,
  state: 'fulfilled' | 'closed',
) {
  getRuntimeSocketServer()
    ?.of('/notifications')
    .to(`user:${payer}`)
    .emit('boost:checkout', {
      postId,
      contributionId,
      status: state === 'fulfilled' ? 'paid' : 'closed',
    });
}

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
  if (payment.state !== 'pending') {
    emitBoostCheckout(input.contributorOxyUserId, input.postId, contribution.id, payment.state);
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
  refundId?: string,
): Promise<void> {
  const order = await findBoostCheckout(payer, withdrawal.operationKey);
  const total = order?.amountMinor;
  if (!total) throw new BoostCheckoutError('WITHDRAWAL_UNAVAILABLE');
  const expectedRefund = boostRefundAmount(
    order.checkoutContext?.funding?.checkoutAmountMinorUnits ?? total,
    total,
    withdrawal.undeliveredAmountMicros,
  );
  const response = await gateway.withdraw(payer, withdrawal, refundId);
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

/** This path is called only by a verified Peable event. */
export async function acceptBoostCheckoutEvent(
  gateway: BoostCheckoutGateway,
  key: string,
  sessionId: string,
  expectTerminal: boolean,
) {
  const order = await findBoostCheckoutForEvent(key);
  if (order?.status !== 'pending_payment') return;
  const payment = await gateway.read(order.contributorOxyUserId, key, sessionId);
  if (payment.state === 'pending') {
    // Let Peable retry a terminal event whose authoritative state has not
    // caught up. A broadcast FairCoin payment will send its own later event.
    if (expectTerminal) throw new BoostCheckoutError();
    return;
  }
  if (!(await applyPayment(order.id, payment))) {
    const current = await findBoostCheckout(order.contributorOxyUserId, key);
    if (!current || current.status === 'pending_payment') throw new BoostCheckoutError();
    return;
  }
  emitBoostCheckout(order.contributorOxyUserId, order.postId, order.id, payment.state);
}

type WithdrawalRequest = Awaited<ReturnType<typeof listBoostWithdrawalDispatches>>[number];

async function dispatchWithdrawal(
  gateway: BoostCheckoutGateway,
  request: WithdrawalRequest,
  refundId?: string,
) {
  const { id, payer, operationKey, withdrawalId, undeliveredAmountMicros, requestedAt } = request;
  if (!payer || !operationKey || !withdrawalId || !undeliveredAmountMicros || !requestedAt) return;
  await submitWithdrawal(
    gateway,
    payer,
    id,
    {
      operationKey,
      withdrawalId,
      undeliveredAmountMicros,
      requestedAt: requestedAt.toISOString(),
    },
    refundId,
  );
}

/** Retry undelivered refund commands, leaving in-progress refunds to signed events. */
export async function retryBoostWithdrawalRequests(gateway: BoostCheckoutGateway) {
  for (const request of await listBoostWithdrawalDispatches()) {
    try {
      await dispatchWithdrawal(gateway, request);
    } catch (error) {
      logger.warn('Boost withdrawal dispatch deferred', { error });
    } finally {
      await noteWithdrawalDispatch(request.id);
    }
  }
}

export async function acceptBoostRefundEvent(
  gateway: BoostCheckoutGateway,
  withdrawalId: string,
  refundId: string,
) {
  const request = await findBoostWithdrawalForEvent(withdrawalId);
  if (request) await dispatchWithdrawal(gateway, request, refundId);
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
