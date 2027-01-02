import TestRenderer, { act } from 'react-test-renderer';
import { useAuth } from '@oxy.so/services/ui/client';
import { usePlusOffer } from '../usePlusOffer';
import { useMentionPlusAccess } from '../useMentionPlusAccess';

const mockPlans = jest.fn();
const mockAccess = jest.fn();
let mockAccount = 'account-a';
let mockSession = 'session-a';
let mockSignedIn = true;
let mockQueryOptions: Array<{
  queryKey: unknown[];
  enabled: boolean;
  queryFn(): Promise<unknown>;
}> = [];
let mockResult: ReturnType<typeof usePlusOffer>;
const mockBinding = {
  productId: 'product',
  capabilityKey: 'plus',
  offerId: 'offer',
  offerVersion: 1,
};
const mockOffer = {
  productId: 'product',
  offerId: 'offer',
  offerVersion: 1,
  displayName: 'Plus',
  price: { currency: 'USD', amountMinorUnits: 500, interval: 'month' },
};
let mockHasAccess = false;
let mockPurchaseAvailable = true;
let mockQueryError = false;
let mockPricingPending = false;
jest.mock('@/config', () => ({
  MENTION_PLUS_OFFER_ID: 'offer',
  MENTION_PLUS_OFFER_VERSION: '1',
  MENTION_PLUS_ANNUAL_OFFER_ID: 'annual',
  MENTION_PLUS_ANNUAL_OFFER_VERSION: '2',
  MENTION_PLUS_PRODUCT_ID: 'product',
  MENTION_PLUS_CAPABILITY_KEY: 'plus',
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: mockAccount },
    canUsePrivateApi: mockSignedIn,
    oxyServices: { billing: { productPlans: mockPlans, productAccess: mockAccess } },
  }),
  useOxy: () => ({ activeSessionId: mockSession }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryKey: unknown[]; enabled: boolean; queryFn(): Promise<unknown> }) => {
    mockQueryOptions.push(options);
    return {
      data: options.queryKey.includes('mention-plus-access')
        ? mockHasAccess
        : mockPricingPending
          ? undefined
          : { offer: mockOffer, purchaseAvailable: mockPurchaseAvailable },
      isPending: !options.queryKey.includes('mention-plus-access') && mockPricingPending,
      isError: mockQueryError,
    };
  },
}));
function Probe() {
  mockResult = usePlusOffer();
  return null;
}
let renderer: TestRenderer.ReactTestRenderer;
beforeEach(() => {
  mockAccount = 'account-a';
  mockSession = 'session-a';
  mockSignedIn = true;
  mockHasAccess = false;
  mockPurchaseAvailable = true;
  mockQueryError = false;
  mockPricingPending = false;
  mockQueryOptions = [];
  mockPlans.mockResolvedValue({ productId: 'product', purchase: 'available', plans: [mockOffer] });
  mockAccess.mockResolvedValue({
    subjectAccountId: 'account-a',
    productId: 'product',
    capabilities: [{ key: 'plus', grantIds: ['grant'] }],
  });
});
afterEach(() => {
  act(() => renderer?.unmount());
});
it('fetches public product pricing while signed out and keeps access disabled', async () => {
  mockSignedIn = false;
  act(() => {
    renderer = TestRenderer.create(<Probe />);
  });
  expect(mockQueryOptions[0].enabled).toBe(true);
  expect(mockQueryOptions[1].enabled).toBe(false);
  expect(await mockQueryOptions[0].queryFn()).toEqual({
    offer: mockOffer,
    purchaseAvailable: true,
  });
  expect(mockPlans).toHaveBeenCalledWith('product');
  expect(mockResult.hasAccess).toBe(false);
});
it('checks the exact product capability for the original account and rejects stale identity', async () => {
  act(() => {
    renderer = TestRenderer.create(<Probe />);
  });
  expect(await mockQueryOptions[1].queryFn()).toBe(true);
  expect(mockAccess).toHaveBeenCalledWith({
    schemaVersion: 1,
    productId: mockBinding.productId,
    subjectAccountId: 'account-a',
  });
  mockAccess.mockResolvedValue({
    subjectAccountId: 'account-b',
    productId: 'product',
    capabilities: [],
  });
  await expect(mockQueryOptions[1].queryFn()).rejects.toThrow('Account changed');
});
it('drops access and price on authority failure and isolates account/session query keys', () => {
  mockHasAccess = true;
  act(() => {
    renderer = TestRenderer.create(<Probe />);
  });
  expect(mockResult.hasAccess).toBe(true);
  const priorKey = mockQueryOptions[1].queryKey;
  mockAccount = 'account-b';
  mockSession = 'session-b';
  mockQueryError = true;
  act(() => {
    renderer.update(<Probe />);
  });
  expect(mockQueryOptions[3].queryKey).not.toEqual(priorKey);
  expect(mockResult.hasAccess).toBe(false);
  expect(mockResult.accessFailed).toBe(true);
  expect(mockResult.offer).toBeNull();
});
it('recognizes existing included access without a standalone offer being configured', () => {
  jest.isolateModules(() => {
    const config = jest.requireMock('@/config') as Record<string, string | undefined>;
    const original = config.MENTION_PLUS_OFFER_ID;
    config.MENTION_PLUS_OFFER_ID = undefined;
    try {
      const isolated = require('../usePlusOffer') as typeof import('../usePlusOffer');
      mockHasAccess = true;
      mockQueryOptions = [];
      function IsolatedProbe() {
        mockResult = isolated.usePlusOffer();
        return null;
      }
      act(() => {
        renderer = TestRenderer.create(<IsolatedProbe />);
      });
      const result = mockResult;
      expect(mockQueryOptions[0].enabled).toBe(false);
      expect(mockQueryOptions[1].enabled).toBe(true);
      expect(result.hasAccess).toBe(true);
      expect(result.offer).toBeNull();
    } finally {
      config.MENTION_PLUS_OFFER_ID = original;
    }
  });
});
it('does not guess entitlement identity when product registration is missing', async () => {
  mockPlans.mockClear();
  mockAccess.mockClear();
  let read: (() => Promise<unknown>) | undefined;
  jest.isolateModules(() => {
    const config = jest.requireMock('@/config') as Record<string, string | undefined>;
    const original = config.MENTION_PLUS_PRODUCT_ID;
    config.MENTION_PLUS_PRODUCT_ID = undefined;
    try {
      const isolated = require('../usePlusOffer') as typeof import('../usePlusOffer');
      mockQueryOptions = [];
      function IsolatedProbe() {
        mockResult = isolated.usePlusOffer();
        return null;
      }
      act(() => {
        renderer = TestRenderer.create(<IsolatedProbe />);
      });
      expect(mockResult.hasAccess).toBe(false);
      expect(mockQueryOptions[1].enabled).toBe(false);
      read = mockQueryOptions[1].queryFn;
    } finally {
      config.MENTION_PLUS_PRODUCT_ID = original;
    }
  });
  await expect(read?.()).rejects.toThrow('Sign in required');
  // A manual refresh can call even a disabled query.
  await expect(mockQueryOptions[0].queryFn()).resolves.toBeNull();
  expect(mockPlans).not.toHaveBeenCalled();
  expect(mockAccess).not.toHaveBeenCalled();
});

it('checks the exact annual binding against the approved monthly amount and keeps price query keys distinct', async () => {
  function AnnualProbe() {
    mockResult = usePlusOffer('year');
    return null;
  }
  const annual = {
    ...mockOffer,
    offerId: 'annual',
    offerVersion: 2,
    price: { ...mockOffer.price, amountMinorUnits: 4800, interval: 'year' },
  };
  mockPlans.mockResolvedValue({
    productId: 'product',
    purchase: 'available',
    plans: [mockOffer, annual],
  });
  act(() => {
    renderer = TestRenderer.create(<AnnualProbe />);
  });
  expect(await mockQueryOptions[0].queryFn()).toEqual({ offer: annual, purchaseAvailable: true });
  expect(mockResult.binding).toMatchObject({ offerId: 'annual', offerVersion: 2 });
  expect(mockQueryOptions[0].queryKey).toContain('offer');
  expect(mockQueryOptions[0].queryKey).toContain('annual');
  mockPlans.mockResolvedValue({
    productId: 'product',
    purchase: 'available',
    plans: [mockOffer, { ...annual, price: { ...annual.price, amountMinorUnits: 4900 } }],
  });
  expect(await mockQueryOptions[0].queryFn()).toEqual({ offer: null, purchaseAvailable: false });
});

it('shows an exact published price while purchase readiness remains unavailable', async () => {
  mockPurchaseAvailable = false;
  mockPlans.mockResolvedValue({
    productId: 'product',
    purchase: 'unavailable',
    plans: [mockOffer],
  });
  act(() => {
    renderer = TestRenderer.create(<Probe />);
  });
  expect(await mockQueryOptions[0].queryFn()).toEqual({
    offer: mockOffer,
    purchaseAvailable: false,
  });
  expect(mockResult.offer).toEqual(mockOffer);
  expect(mockResult.purchaseAvailable).toBe(false);
});

it('keeps checkout unavailable while the authoritative catalogue has not arrived', () => {
  mockPricingPending = true;
  act(() => {
    renderer = TestRenderer.create(<Probe />);
  });
  expect(mockResult.loading).toBe(true);
  expect(mockResult.offer).toBeNull();
  expect(mockResult.purchaseAvailable).toBe(false);
  mockPricingPending = false;
  act(() => renderer.update(<Probe />));
  expect(mockResult.loading).toBe(false);
  expect(mockResult.offer).toEqual(mockOffer);
  expect(mockResult.purchaseAvailable).toBe(true);
});

it('reads only the session-scoped entitlement for a settings control, never the offer catalogue', async () => {
  mockPlans.mockClear();
  mockAccess.mockClear();
  mockHasAccess = true;
  function Granted() {
    return null;
  }
  function Access({ enabled }: { enabled?: boolean }) {
    return useMentionPlusAccess(useAuth(), enabled).hasAccess ? <Granted /> : null;
  }
  const granted = () => renderer.root.findAllByType(Granted).length === 1;
  act(() => {
    renderer = TestRenderer.create(<Access enabled={false} />);
  });
  expect(mockQueryOptions).toHaveLength(1);
  expect(mockQueryOptions[0].enabled).toBe(false);
  expect(granted()).toBe(false);
  act(() => {
    renderer.update(<Access />);
  });
  expect(mockQueryOptions).toHaveLength(2);
  const access = mockQueryOptions[1];
  expect(access.enabled).toBe(true);
  expect(access.queryKey).toEqual(
    expect.arrayContaining(['account-a', 'session-a', 'product', 'plus']),
  );
  expect(await access.queryFn()).toBe(true);
  expect(granted()).toBe(true);
  mockAccess.mockResolvedValueOnce({
    subjectAccountId: 'account-a',
    productId: 'product',
    capabilities: [{ key: 'plus', grantIds: [] }],
  });
  expect(await access.queryFn()).toBe(false);
  mockAccess.mockResolvedValueOnce({
    subjectAccountId: 'account-a',
    productId: 'other',
    capabilities: [{ key: 'plus', grantIds: ['grant'] }],
  });
  await expect(access.queryFn()).rejects.toThrow('Account changed');
  mockSession = '';
  act(() => {
    renderer.update(<Access enabled />);
  });
  expect(mockQueryOptions.at(-1)?.enabled).toBe(false);
  expect(granted()).toBe(false);
  expect(mockPlans).not.toHaveBeenCalled();
});
