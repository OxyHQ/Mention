import { checkoutProviderFailureOf, checkoutProviderMessageKey } from '../checkoutProviderError';
import { catalogText } from '@/test-support/catalog';

/** What the linked Oxy client rejects with for a flat `{ error: 'CODE' }` body. */
function oxyError(status: number, body: Record<string, unknown>, extra: object = {}) {
  return Object.assign(new Error(String(body.error)), {
    status,
    response: { status, statusText: '', data: body },
    ...extra,
  });
}

it.each([
  [
    oxyError(429, { error: 'CHECKOUT_PROVIDER_RATE_LIMITED', retryAfterSeconds: 42 }),
    'rateLimited',
    42,
  ],
  [
    oxyError(503, { error: 'CHECKOUT_PROVIDER_UNAVAILABLE', retryAfterSeconds: 30 }),
    'unavailable',
    30,
  ],
  [
    Object.assign(new Error('x'), { code: 'CHECKOUT_PROVIDER_UNAVAILABLE' }),
    'unavailable',
    undefined,
  ],
  [
    oxyError(
      429,
      { error: { code: 'CHECKOUT_PROVIDER_RATE_LIMITED' } },
      { details: { retryAfterSeconds: 7 } },
    ),
    'rateLimited',
    7,
  ],
  [Object.assign(new Error('Too many requests'), { status: 429 }), 'rateLimited', undefined],
])('classifies the provider failure (%#)', (error, kind, retryAfterSeconds) => {
  expect(checkoutProviderFailureOf(error)).toEqual({
    kind,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });
});

it.each([
  new Error('network lost'),
  oxyError(503, { error: 'CHECKOUT_NOT_CONFIGURED' }),
  oxyError(409, { error: 'PAYMENT_REVIEW_REQUIRED' }),
  'Peable request failed with status 500',
  null,
  undefined,
])('leaves any other failure to the generic copy (%#)', (error) => {
  expect(checkoutProviderFailureOf(error)).toBeUndefined();
});

it('maps both kinds to catalog copy that never carries provider wording', () => {
  for (const kind of ['rateLimited', 'unavailable'] as const) {
    const key = checkoutProviderMessageKey({ kind });
    const text = catalogText(key);
    expect(text).not.toBe(key);
    expect(text).not.toMatch(/Peable request failed|status \d{3}|429/);
  }
});
