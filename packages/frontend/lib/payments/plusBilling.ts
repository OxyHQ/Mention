import { OXY_BASE_URL } from '@/config';
import { oxyServices } from '@/lib/oxyServices';
import { parseContract, personalPlanCheckoutResultCheck } from '@oxy.so/contracts/client';
import type { PlusCadence } from './plusCheckout';

const client = oxyServices.createLinkedClient({ baseURL: OXY_BASE_URL, enableRetry: false }).client;

export async function getPlusCheckoutReview() {
  const review = await client.get<{
    termsVersion: string;
    renewalDates: Record<PlusCadence, string>;
  }>('/billing/mention-plus/checkout');
  if (
    typeof review.termsVersion !== 'string' ||
    !review.termsVersion ||
    !Number.isFinite(Date.parse(review.renewalDates?.month)) ||
    !Number.isFinite(Date.parse(review.renewalDates?.year))
  )
    throw new Error('Invalid Mention Plus checkout review');
  return review;
}

export async function startPlusCheckout(request: {
  expectedSubjectAccountId: string;
  offerId: string;
  offerVersion: number;
  idempotencyKey: string;
  country?: string;
  review: {
    immediateStart: true;
    termsVersion: string;
    amountMinorUnits: number;
    currency: string;
    renewalDate: string;
  };
}) {
  return parseContract(
    personalPlanCheckoutResultCheck,
    await client.post('/billing/mention-plus/checkout', request),
  );
}

export async function getPlusWithdrawals(accountId: string) {
  const result = await client.get<{
    withdrawals: { sourceId: string; requestedAt: string | null }[];
  }>('/billing/mention-plus/withdrawals', {
    params: { expectedSubjectAccountId: accountId },
  });
  return result.withdrawals;
}

export async function withdrawPlus(accountId: string, sourceId: string) {
  await client.post('/billing/mention-plus/withdrawals', {
    expectedSubjectAccountId: accountId,
    sourceId,
  });
}
