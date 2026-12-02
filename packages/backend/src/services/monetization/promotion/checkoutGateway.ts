import { handleHttpError, isHttpRequestError } from '@oxy.so/core';
import { z } from 'zod';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';

export const BOOST_TERMS_URL = 'https://oxy.so/transparency/legal/terms/#section-24-heading-6';
export const boostTermsVersion = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/);

const checkoutPath = '/billing/mention-boost/checkout';
const operationKey = z.string().regex(/^[A-Za-z0-9_-]{8,160}$/);
const euros = z.literal('EUR');

const reviewSchema = z
  .object({
    termsVersion: boostTermsVersion,
    currency: euros,
    minAmountMinorUnits: z.number().int().positive(),
    maxAmountMinorUnits: z.number().int().positive(),
  })
  .refine((review) => review.minAmountMinorUnits <= review.maxAmountMinorUnits);

const paymentFields = {
  intentId: z.uuid(),
  operationKey,
  accountId: z.string().min(1),
  postId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
  amount: z.number().positive(),
  currency: euros,
};
const paymentSchema = z.discriminatedUnion('state', [
  z.object({
    ...paymentFields,
    state: z.literal('pending'),
    checkoutUrl: z
      .url({ protocol: /^https$/ })
      .refine((value) => {
        const url = new URL(value);
        return !url.username && !url.password;
      })
      .optional(),
  }),
  z.object({
    ...paymentFields,
    state: z.literal('fulfilled'),
    paidAt: z.iso.datetime(),
    withdrawalDeadline: z.iso.datetime(),
  }),
  z.object({ ...paymentFields, state: z.literal('closed') }),
]);

const withdrawalReceiptSchema = z.object({
  operationKey,
  withdrawalId: operationKey,
  requestedAt: z.iso.datetime(),
  refundAmountMinorUnits: z.number().int().nonnegative(),
  currency: euros,
  state: z.enum(['pending', 'refunded', 'manual_review']),
});

export type BoostPayment = z.infer<typeof paymentSchema>;
export type BoostWithdrawalState = z.infer<typeof withdrawalReceiptSchema>['state'];

export interface BoostWithdrawal {
  operationKey: string;
  withdrawalId: string;
  undeliveredAmountMicros: number;
  requestedAt: string;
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
  readReview(accountId: string): Promise<z.infer<typeof reviewSchema>>;
  start(accountId: string, input: BoostCheckoutRequest): Promise<BoostPayment>;
  read(accountId: string, key: string): Promise<BoostPayment>;
  withdraw(
    accountId: string,
    input: BoostWithdrawal,
  ): Promise<z.infer<typeof withdrawalReceiptSchema>>;
}

// Oxy's Boost routes use a legacy { error: code } body. Accept only the
// documented code/status pairs and keep raw billing responses out of logs.
const billingFailures = {
  ACCOUNT_UNAVAILABLE: 403,
  BILLING_EMAIL_REQUIRED: 403,
  CHECKOUT_NOT_FOUND: 404,
  WITHDRAWAL_UNAVAILABLE: 404,
  CHECKOUT_REVIEW_CHANGED: 409,
  IDEMPOTENCY_CONFLICT: 409,
  INVALID_BOOST_AMOUNT: 422,
  payment_unavailable: 503,
} as const;
type BillingFailureCode = keyof typeof billingFailures;

export class BoostCheckoutError extends Error {
  readonly status: number;

  constructor(readonly code: BillingFailureCode = 'payment_unavailable') {
    super(code);
    this.status = billingFailures[code];
  }
}

function billingError(error: unknown): BoostCheckoutError {
  const failure = isHttpRequestError(error) ? error : handleHttpError(error);
  const body = isHttpRequestError(error) ? error.response?.data : undefined;
  const bareCode = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
  // The SDK's public request lane may preserve a legacy bare code as the
  // error message only. Recognize it with the same status-bound allowlist.
  for (const code of [bareCode, failure.code, failure.message]) {
    if (typeof code !== 'string' || !Object.hasOwn(billingFailures, code)) continue;
    const known = code as BillingFailureCode;
    if (failure.status === billingFailures[known]) return new BoostCheckoutError(known);
  }
  return new BoostCheckoutError();
}

async function request<T extends z.ZodType>(
  payer: string,
  method: 'GET' | 'POST',
  path: string,
  result: T,
  body?: object,
): Promise<z.output<T>> {
  let response: unknown;
  try {
    response = await getServiceOxyClient()
      .actingFor({ accountId: payer })
      .request<unknown>(method, path, body, { cache: false, deduplicate: false, retry: false });
  } catch (error) {
    throw billingError(error);
  }
  const parsed = result.safeParse(response);
  if (!parsed.success) throw new BoostCheckoutError();
  return parsed.data;
}

function assertPaymentBinding(payment: BoostPayment, payer: string, key: string): void {
  if (payment.accountId !== payer || payment.operationKey !== key) throw new BoostCheckoutError();
}

/** Oxy's declared oxy:mention-boost receiver over the process workload lane. */
export const oxyBoostCheckoutGateway: BoostCheckoutGateway = {
  readReview: (payer) => request(payer, 'GET', checkoutPath, reviewSchema),
  async start(payer, input) {
    const payment = await request(payer, 'POST', checkoutPath, paymentSchema, input);
    assertPaymentBinding(payment, payer, input.idempotencyKey);
    if (payment.postId !== input.postId || payment.amount !== input.amount) {
      throw new BoostCheckoutError();
    }
    return payment;
  },
  async read(payer, key) {
    const status = await request(
      payer,
      'GET',
      `${checkoutPath}/${encodeURIComponent(key)}`,
      paymentSchema,
    );
    assertPaymentBinding(status, payer, key);
    // The status endpoint never returns a checkout capability.
    if (status.state === 'pending' && status.checkoutUrl) throw new BoostCheckoutError();
    return status;
  },
  withdraw: (payer, input) =>
    request(payer, 'POST', '/billing/mention-boost/withdrawals', withdrawalReceiptSchema, input),
};
