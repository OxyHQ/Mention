import { z } from 'zod';

export const BOOST_TERMS_URL = 'https://oxy.so/transparency/legal/terms/#section-24-heading-6';
export const boostTermsVersion = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/);
export const BOOST_WITHDRAWAL_WINDOW_MS = 14 * 86_400_000;

export interface BoostReview {
  termsVersion: string;
  currency: 'EUR';
  minAmountMinorUnits: number;
  maxAmountMinorUnits: number;
}

export interface BoostFunding {
  consumptionId: string;
  creditAmountMinorUnits: number;
  checkoutAmountMinorUnits: number;
}

export interface BoostCheckoutContext {
  billingPeriodId: string | null;
  merchantId: string;
  livemode: boolean;
  taxCode: string;
  returnUrl: string;
  expiresAt: number;
  funding?: BoostFunding;
  customerId?: string;
  sessionId?: string;
}

export interface BoostCheckoutSession {
  clientSecret: string;
  checkoutAmountMinorUnits: number;
  currency: 'EUR';
  livemode: boolean;
}

interface BoostPaymentBinding {
  intentId: string;
  operationKey: string;
  accountId: string;
  postId: string;
  amount: number;
  currency: 'EUR';
}

export type BoostPayment = BoostPaymentBinding &
  (
    | { state: 'pending'; checkout?: BoostCheckoutSession }
    | { state: 'fulfilled'; paidAt: string; withdrawalDeadline: string }
    | { state: 'closed' }
  );

export type BoostWithdrawalState = 'pending' | 'refunded' | 'manual_review';

export interface BoostWithdrawal {
  operationKey: string;
  withdrawalId: string;
  undeliveredAmountMicros: number;
  requestedAt: string;
}

export interface BoostWithdrawalReceipt extends BoostWithdrawal {
  refundAmountMinorUnits: number;
  currency: 'EUR';
  state: BoostWithdrawalState;
}

export interface BoostCheckoutRequest {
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
}

export interface BoostCheckoutGateway {
  readReview(accountId: string): Promise<BoostReview>;
  start(accountId: string, input: BoostCheckoutRequest): Promise<BoostPayment>;
  read(accountId: string, key: string, sessionId?: string): Promise<BoostPayment>;
  withdraw(
    accountId: string,
    input: BoostWithdrawal,
    refundId?: string,
  ): Promise<BoostWithdrawalReceipt>;
}

const billingFailures = {
  ACCOUNT_UNAVAILABLE: 403,
  BILLING_EMAIL_REQUIRED: 403,
  CHECKOUT_NOT_FOUND: 404,
  WITHDRAWAL_UNAVAILABLE: 404,
  CHECKOUT_REVIEW_CHANGED: 409,
  IDEMPOTENCY_CONFLICT: 409,
  BOOST_CREDIT_PERIOD_CHANGED: 409,
  BOOST_CREDIT_CURRENCY_MISMATCH: 409,
  INVALID_BOOST_AMOUNT: 422,
  payment_unavailable: 503,
} as const;

export class BoostCheckoutError extends Error {
  readonly status: number;

  constructor(readonly code: keyof typeof billingFailures = 'payment_unavailable') {
    super(code);
    this.status = billingFailures[code];
  }
}

export function boostRefundAmount(
  checkoutAmountMinorUnits: number,
  totalAmountMinorUnits: number,
  undeliveredAmountMicros: number,
): number {
  const totalMicros = BigInt(totalAmountMinorUnits) * 10_000n;
  const share = BigInt(checkoutAmountMinorUnits) * BigInt(undeliveredAmountMicros);
  return Number((share + totalMicros / 2n) / totalMicros);
}
