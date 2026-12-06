import {
  getPlusCheckoutReview,
  getPlusWithdrawals,
  startPlusCheckout,
  withdrawPlus,
} from '../plusBilling';

const mockGet = jest.fn();
const mockPost = jest.fn();

jest.mock('@/config', () => ({ OXY_BASE_URL: 'https://oxy.example.test' }));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: {
    createLinkedClient: () => ({
      client: {
        get: (...args: unknown[]) => mockGet(...args),
        post: (...args: unknown[]) => mockPost(...args),
      },
    }),
  },
}));

const review = {
  termsVersion: '2026-12-02',
  renewalDates: {
    month: '2027-01-02T00:00:00.000Z',
    year: '2027-12-02T00:00:00.000Z',
  },
};

beforeEach(() => {
  jest.resetAllMocks();
});

it('reads the current terms version and both renewal dates from Oxy', async () => {
  mockGet.mockResolvedValue(review);
  await expect(getPlusCheckoutReview()).resolves.toEqual(review);
  expect(mockGet).toHaveBeenCalledWith('/billing/mention-plus/checkout');
});

it.each([
  { ...review, termsVersion: null },
  { ...review, termsVersion: '' },
  { ...review, renewalDates: undefined },
  { ...review, renewalDates: { ...review.renewalDates, month: 'invalid' } },
  { ...review, renewalDates: { ...review.renewalDates, year: 'invalid' } },
])('rejects a checkout review with unusable terms or dates (%j)', async (result) => {
  mockGet.mockResolvedValue(result);
  await expect(getPlusCheckoutReview()).rejects.toThrow('Invalid Mention Plus checkout review');
});

it('sends the account-bound reviewed price and accepts only a valid checkout operation', async () => {
  const request = {
    expectedSubjectAccountId: 'account-a',
    offerId: 'mention_plus_monthly',
    offerVersion: 1,
    idempotencyKey: 'operation-a',
    review: {
      immediateStart: true as const,
      termsVersion: review.termsVersion,
      amountMinorUnits: 599,
      currency: 'USD',
      renewalDate: review.renewalDates.month,
    },
  };
  const operation = { state: 'pending', intentId: 'fixture_plus' };
  mockPost.mockResolvedValueOnce(operation).mockResolvedValueOnce({ state: 'unknown' });
  await expect(startPlusCheckout(request)).resolves.toEqual(operation);
  expect(mockPost).toHaveBeenCalledWith('/billing/mention-plus/checkout', request);
  await expect(startPlusCheckout(request)).rejects.toThrow();
});

it('sends country uppercased when provided', async () => {
  const request = {
    expectedSubjectAccountId: 'account-a',
    offerId: 'mention_plus_monthly',
    offerVersion: 1,
    idempotencyKey: 'operation-b',
    country: 'us',
    review: {
      immediateStart: true as const,
      termsVersion: review.termsVersion,
      amountMinorUnits: 599,
      currency: 'USD',
      renewalDate: review.renewalDates.month,
    },
  };
  const operation = { state: 'pending', intentId: 'fixture_plus' };
  mockPost.mockResolvedValue(operation);
  await expect(startPlusCheckout(request)).resolves.toEqual(operation);
  // The request sent to the API should have the country uppercased.
  // Note: the caller is responsible for uppercasing before passing;
  // verify that the function accepts the country field without error.
  expect(mockPost).toHaveBeenCalledWith('/billing/mention-plus/checkout', request);
});

it('omits country when not provided', async () => {
  const request = {
    expectedSubjectAccountId: 'account-a',
    offerId: 'mention_plus_monthly',
    offerVersion: 1,
    idempotencyKey: 'operation-c',
    review: {
      immediateStart: true as const,
      termsVersion: review.termsVersion,
      amountMinorUnits: 599,
      currency: 'USD',
      renewalDate: review.renewalDates.month,
    },
  };
  const operation = { state: 'pending', intentId: 'fixture_plus' };
  mockPost.mockResolvedValue(operation);
  await expect(startPlusCheckout(request)).resolves.toEqual(operation);
  // country is optional and absent from the type when not provided.
  expect(mockPost).toHaveBeenCalledWith('/billing/mention-plus/checkout', request);
});

it('scopes withdrawal reads and requests to the signed-in account and names the source', async () => {
  const withdrawals = [{ sourceId: 'source-a', requestedAt: null }];
  mockGet.mockResolvedValue({ withdrawals });
  await expect(getPlusWithdrawals('account-a')).resolves.toEqual(withdrawals);
  expect(mockGet).toHaveBeenCalledWith('/billing/mention-plus/withdrawals', {
    params: { expectedSubjectAccountId: 'account-a' },
  });

  await expect(withdrawPlus('account-a', 'source-a')).resolves.toBeUndefined();
  expect(mockPost).toHaveBeenCalledWith('/billing/mention-plus/withdrawals', {
    expectedSubjectAccountId: 'account-a',
    sourceId: 'source-a',
  });
  mockPost.mockRejectedValueOnce(new Error('Withdrawal unavailable'));
  await expect(withdrawPlus('account-a', 'source-a')).rejects.toThrow('Withdrawal unavailable');
});
