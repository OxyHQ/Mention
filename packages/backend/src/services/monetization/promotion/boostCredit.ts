import { isHttpRequestError } from '@oxy.so/core';
import { z } from 'zod';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';
import { BoostCheckoutError } from './checkoutGateway';

const creditPath = '/billing/mention-boost-credits';
const creditSchema = z.object({
  remainingAmountMinorUnits: z.number().int().nonnegative(),
  currency: z.literal('EUR'),
  billingPeriodId: z.string().min(1).nullable(),
  periodEndsAt: z.iso.datetime().nullable(),
});
const receiptSchema = z.object({
  consumptionId: z.string().min(1),
  checkoutKey: z.string().min(1),
  billingPeriodId: z.string().min(1).nullable(),
  currency: z.literal('EUR'),
  creditAmountMinorUnits: z.number().int().nonnegative(),
  checkoutAmountMinorUnits: z.number().int().nonnegative(),
  state: z.enum(['held', 'settled', 'released']),
});

export interface BoostCreditRequest {
  checkoutKey: string;
  billingPeriodId: string | null;
  currency: 'EUR';
  amountMinorUnits: number;
}

export interface BoostCreditClient {
  readCredit(payer: string): Promise<z.output<typeof creditSchema>>;
  consumeCredit(payer: string, input: BoostCreditRequest): Promise<z.output<typeof receiptSchema>>;
  resolveCredit(
    payer: string,
    input: { checkoutKey: string; outcome: 'paid' | 'never_paid' },
  ): Promise<z.output<typeof receiptSchema>>;
}

async function request<T extends z.ZodType>(
  payer: string,
  method: 'GET' | 'POST',
  path: string,
  schema: T,
  body?: object,
): Promise<z.output<T>> {
  let response: unknown;
  try {
    response = await getServiceOxyClient()
      .actingFor({ accountId: payer })
      .request<unknown>(method, path, body, { cache: false, deduplicate: false, retry: false });
  } catch (error) {
    if (isHttpRequestError(error) && error.status === 409) {
      const body = error.response?.data;
      const bareCode = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
      for (const code of [bareCode, error.code, error.message]) {
        if (
          code === 'BOOST_CREDIT_CURRENCY_MISMATCH' ||
          code === 'BOOST_CREDIT_PERIOD_CHANGED' ||
          code === 'IDEMPOTENCY_CONFLICT'
        )
          throw new BoostCheckoutError(code);
      }
    }
    throw new BoostCheckoutError();
  }
  const parsed = schema.safeParse(response);
  if (!parsed.success) throw new BoostCheckoutError();
  return parsed.data;
}

export const oxyBoostCreditClient: BoostCreditClient = {
  readCredit: (payer) => request(payer, 'GET', `${creditPath}?currency=EUR`, creditSchema),
  consumeCredit: (payer, input) =>
    request(payer, 'POST', `${creditPath}/consume`, receiptSchema, input),
  resolveCredit: (payer, input) =>
    request(payer, 'POST', `${creditPath}/resolve`, receiptSchema, input),
};
