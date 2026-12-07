import { useEffect as mockUseEffect, type ComponentProps } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Linking, Platform } from 'react-native';
import { Checkbox } from '@oxy.so/bloom/checkbox';
import type { PeableSheetCheckout, SheetCheckoutDetails } from '@peable.to/sdk/checkout/ui';
import { PlusPaymentSheet } from '../PlusPaymentSheet';
import { Link } from '@/lib/navigation/router';
import type { PlusOffer } from '@/lib/payments/plusCheckout';
import mockEnglish from '@/locales/en.json';
import mockSpanish from '@/locales/es.json';

let mockProps: ComponentProps<typeof PeableSheetCheckout> | undefined;
let mockMounts = 0;
let mockUnmounts = 0;
const mockToast = jest.fn();
const mockCheckout = jest.fn();
const mockAccess = jest.fn();
const mockKey = jest.fn();
const mockClearKey = jest.fn();
const mockInvalidate = jest.fn().mockResolvedValue(undefined);
const mockSignIn = jest.fn();
const mockBrowser = jest.fn().mockResolvedValue({ type: 'cancel' });
const mockDismiss = jest.fn();
const mockClose = jest.fn();
let mockUser = {
  id: 'account-a',
  username: 'alex',
  email: 'alex@example.test',
  name: { displayName: 'Alex' },
};
let mockSession = 'session-a';
let mockPrivate = true;
let mockIncluded = false;
let mockAvailable = true;
let mockLanguage: 'en' | 'es' = 'en';
const offer: PlusOffer = {
  productId: 'mention',
  offerId: 'mention_plus_monthly',
  offerVersion: 1,
  displayName: 'Mention Plus',
  price: {
    currency: 'USD',
    amountMinorUnits: 599,
    interval: 'month' as const,
    trial: 'none',
    taxTreatment: 'inclusive',
    merchantTotal: 'final',
  },
};
let mockOffer: PlusOffer | null = offer;
const binding = {
  productId: 'mention',
  capabilityKey: 'plus',
  offerId: 'mention_plus_monthly',
  offerVersion: 1,
};
let mockBinding = binding;
const mockSessionId = 'cs_0123456789abcdef01234567';
const mockSecret = `${mockSessionId}_secret_0123456789abcdef`;
const mockUrl = `https://checkout.peable.to/c/${mockSessionId}#cs=${mockSecret}`;
const mockServices = {
  billing: { productAccess: mockAccess },
};

let pickerProps: { selected: string | null; onSelect(code: string): void } | null = null;
const mockDefaultCountryFrom = jest.fn().mockReturnValue('US');

jest.mock('@/lib/payments/billingCountry', () => ({
  defaultCountryFrom: (...args: unknown[]) => mockDefaultCountryFrom(...args),
}));
jest.mock('@peable.to/sdk/checkout/ui', () => ({
  PeableSheetCheckout: (props: ComponentProps<typeof PeableSheetCheckout>) => {
    mockProps = props;
    mockUseEffect(() => {
      mockMounts++;
      return () => {
        mockUnmounts++;
      };
    }, []);
    return <>{props.preparation?.renderAdditionalDetails?.({ disabled: false, details })}</>;
  },
  SheetPreparationError: class extends Error {
    outcome: string;
    constructor(message: string, outcome: string) {
      super(message);
      this.outcome = outcome;
    }
  },
  sheetSourceFromUrl: (url: string) =>
    url === mockUrl
      ? { type: 'checkout_session', id: mockSessionId, clientSecret: mockSecret }
      : null,
}));
jest.mock('@/hooks/usePlusOffer', () => ({
  usePlusOffer: () => ({
    offer: mockOffer,
    binding: mockBinding,
    loading: false,
    failed: false,
    hasAccess: mockIncluded,
    purchaseAvailable: mockAvailable,
  }),
}));
const mockSignalHandlers = new Set<(payload: unknown) => void>();
const mockFocusListeners = new Set<(event: string) => void>();
const emitSignal = () =>
  act(async () =>
    mockSignalHandlers.forEach((handler) => {
      handler({});
    }),
  );
const emitFocus = () =>
  act(async () =>
    mockFocusListeners.forEach((listener) => {
      listener('focus');
    }),
  );
jest.mock('@oxy.so/bloom-data', () => ({
  environment: {
    subscribe: (listener: (event: string) => void) => {
      mockFocusListeners.add(listener);
      return () => mockFocusListeners.delete(listener);
    },
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useOxyEvent: (event: string, handler: (payload: unknown) => void) => {
    mockUseEffect(() => {
      if (event !== 'product_access_changed') return;
      mockSignalHandlers.add(handler);
      return () => {
        mockSignalHandlers.delete(handler);
      };
    }, [event, handler]);
  },
  useAuth: () => ({
    user: mockUser,
    oxyServices: mockServices,
    canUsePrivateApi: mockPrivate,
    signIn: mockSignIn,
  }),
  useOxy: () => ({ activeSessionId: mockSession }),
}));
jest.mock('@oxy.so/core', () => ({
  authenticatedApiCall: (_services: unknown, _session: unknown, run: () => unknown) => run(),
}));
jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: mockReview, isError: false }),
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
const mockReview = {
  termsVersion: 'test-terms',
  renewalDates: { month: '2027-01-02T00:00:00.000Z', year: '2027-12-02T00:00:00.000Z' },
};
jest.mock('@/lib/payments/plusBilling', () => ({
  startPlusCheckout: (...args: unknown[]) => mockCheckout(...args),
}));
jest.mock('@oxy.so/bloom/checkbox', () => ({ Checkbox: () => null }));
jest.mock('@oxy.so/bloom/typography', () => ({ Text: 'span' }));
jest.mock('@/lib/payments/plusCheckoutStorage', () => ({
  getPlusCheckoutKey: (...args: unknown[]) => mockKey(...args),
  clearPlusCheckoutKey: (...args: unknown[]) => mockClearKey(...args),
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: (props: object) => <button {...props} /> }));
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: (...args: unknown[]) => mockBrowser(...args),
  dismissBrowser: () => mockDismiss(),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { terms: string }) => {
      const { payment } = (mockLanguage === 'es' ? mockSpanish : mockEnglish).plus;
      if (key === 'plus.payment.termsLink') return payment.termsLink;
      if (key === 'plus.payment.immediateStart') {
        return payment.immediateStart.replace('{{terms}}', values?.terms ?? '');
      }
      if (key === 'plus.payment.billingCountry') return payment.billingCountry;
      if (key === 'plus.payment.billingCountryChoose') return payment.billingCountryChoose;
      if (key === 'plus.payment.unavailableInCountry') return payment.unavailableInCountry;
      return key;
    },
    i18n: { language: mockLanguage },
  }),
}));

jest.mock('../CountryPicker.bloom', () => ({
  CountryPicker: (props: { selected: string | null; onSelect(code: string): void }) => {
    pickerProps = props;
    return null;
  },
}));
jest.mock('@oxy.so/bloom-language/core', () => ({
  toElement: (v: React.ReactNode) => v,
}));

const details: SheetCheckoutDetails = {
  email: 'alex@example.test',
  selectedAddressId: null,
  shipping: {
    name: '',
    line1: '',
    line2: '',
    city: '',
    state: '',
    postalCode: '',
    country: '',
    phone: '',
  },
};
let renderer: TestRenderer.ReactTestRenderer;
const originalOpen = window.open;
const originalOS = Platform.OS;
function preparation() {
  if (!mockProps?.preparation) throw new Error('canonical preparation missing');
  return mockProps.preparation;
}
async function mount() {
  await act(async () => {
    renderer = TestRenderer.create(<PlusPaymentSheet onClose={mockClose} />);
  });
}
async function acceptImmediateStart() {
  await act(async () => renderer.root.findByType(Checkbox).props.onCheckedChange(true));
}
async function prepare() {
  let result: Awaited<ReturnType<ReturnType<typeof preparation>['createSession']>> | undefined;
  await act(async () => {
    result = await preparation().createSession(details, { signal: new AbortController().signal });
  });
  return result;
}
beforeEach(() => {
  jest.clearAllMocks();
  mockSignalHandlers.clear();
  mockFocusListeners.clear();
  mockProps = undefined;
  mockMounts = 0;
  mockUnmounts = 0;
  mockDefaultCountryFrom.mockReturnValue('US');
  mockUser = {
    id: 'account-a',
    username: 'alex',
    email: 'alex@example.test',
    name: { displayName: 'Alex' },
  };
  mockSession = 'session-a';
  mockPrivate = true;
  mockIncluded = false;
  mockAvailable = true;
  mockLanguage = 'en';
  mockOffer = offer;
  mockBinding = binding;
  mockAccess.mockResolvedValue({
    schemaVersion: 1,
    subjectAccountId: 'account-a',
    productId: 'mention',
    evaluatedAt: new Date().toISOString(),
    capabilities: [],
    quotas: [],
    conflicts: [],
  });
  mockKey.mockResolvedValue('durable-key');
  mockClearKey.mockResolvedValue(undefined);
  mockCheckout.mockResolvedValue({ state: 'pending', intentId: 'intent', checkoutUrl: mockUrl });
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  window.open = jest.fn();
});
afterEach(() => {
  act(() => renderer?.unmount());
  window.open = originalOpen;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
  jest.useRealTimers();
});

it('opens the canonical item and subscription review immediately without creating an operation', async () => {
  await mount();
  expect(mockMounts).toBe(1);
  expect(preparation().request).toMatchObject({
    dueTodayMinorUnits: 599,
    requiresShipping: false,
    requiresContact: false,
    paymentMethods: ['card', 'faircoin'],
    recurring: { amountMinorUnits: 599, interval: 'month' },
    items: [
      { id: 'mention_plus_monthly', name: 'Mention Plus', quantity: 1, amountMinorUnits: 599 },
    ],
  });
  expect(preparation().canContinue).toBe(false);
  expect(renderer.root.findByType(Checkbox).props.checked).toBe(false);
  expect(renderer.root.findAllByType(Link).map((link) => link.props.href)).toEqual([
    'https://oxy.so/transparency/legal/terms/#section-12',
    'https://oxy.so/transparency/legal/terms/#section-26',
  ]);
  await expect(prepare()).rejects.toThrow('plus.payment.failed');
  expect(renderer.root.findAllByType('button')).toHaveLength(0);
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockCheckout).not.toHaveBeenCalled();
  expect(mockKey).not.toHaveBeenCalled();
});
it.each([
  [
    'en',
    'Terms',
    'I accept the Terms and want to start now; if I withdraw within 14 days I get back the unused part.',
  ],
  [
    'es',
    'Términos',
    'Acepto los Términos y quiero empezar ya; si desisto en 14 días me devuelven la parte no usada.',
  ],
] as const)(
  'renders the approved %s copy and a clickable inline Terms link',
  async (language, word, copy) => {
    mockLanguage = language;
    await mount();
    const checkbox = renderer.root.findByType(Checkbox);
    const [termsLink] = renderer.root.findAllByType(Link);
    const [beforeTerms, , afterTerms] = termsLink.parent?.props.children ?? [];

    expect(checkbox.props.accessibilityLabel).toBe(copy);
    expect(checkbox.findAllByType(Link)).toHaveLength(0);
    expect(termsLink.props.children).toBe(word);
    expect(`${beforeTerms}${word}${afterTerms}`).toBe(copy);
    expect(termsLink.props.target).toBe('_blank');
    expect(
      termsLink.findAllByProps({ href: termsLink.props.href }).map((node) => ({
        role: node.props.role ?? node.props.accessibilityRole,
        interactive: typeof (node.props.onClick ?? node.props.onPress) === 'function',
      })),
    ).toContainEqual({ role: 'link', interactive: true });
  },
);
it('hands the authoritative session to the same mounted SDK only after Continue', async () => {
  await mount();
  await acceptImmediateStart();
  const result = await prepare();
  expect(result).toEqual({
    source: { type: 'checkout_session', id: mockSessionId, clientSecret: mockSecret },
    expected: { amount: '599', currency: 'USD' },
  });
  expect(mockCheckout).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedSubjectAccountId: 'account-a',
      offerId: 'mention_plus_monthly',
      offerVersion: 1,
      idempotencyKey: 'durable-key',
      country: 'US',
      review: {
        immediateStart: true,
        termsVersion: 'test-terms',
        amountMinorUnits: 599,
        currency: 'USD',
        renewalDate: mockReview.renewalDates.month,
      },
    }),
  );
  expect(mockMounts).toBe(1);
  expect(mockUnmounts).toBe(0);
  expect(mockInvalidate).not.toHaveBeenCalled();
  expect(window.open).not.toHaveBeenCalled();
});
it.each([
  [{ status: 429, message: 'CHECKOUT_PROVIDER_RATE_LIMITED' }, 'plus.payment.rateLimited'],
  [{ status: 503, message: 'CHECKOUT_PROVIDER_UNAVAILABLE' }, 'plus.payment.providerUnavailable'],
])(
  'shows Mention copy, never provider wording, for a provider refusal (%j)',
  async (failure, key) => {
    mockCheckout.mockRejectedValueOnce(
      Object.assign(new Error(failure.message), {
        ...failure,
        // A raw provider message must never be what the payer reads.
        response: {
          data: { error: failure.message, message: 'Peable request failed with status 429' },
        },
      }),
    );
    await mount();
    await acceptImmediateStart();
    const failed = prepare();
    await expect(failed).rejects.toThrow(key);
    await expect(failed).rejects.not.toThrow(/Peable request failed/);
    // The durable key is kept, so Continue retries the same checkout.
    expect(mockClearKey).not.toHaveBeenCalled();
  },
);
it('retains the original offer and durable key through ambiguous retries', async () => {
  mockCheckout.mockRejectedValueOnce(new Error('network lost'));
  await mount();
  await acceptImmediateStart();
  await expect(prepare()).rejects.toThrow('plus.payment.failed');
  mockOffer = { ...offer, price: { ...offer.price, amountMinorUnits: 999 } };
  await act(async () => renderer.update(<PlusPaymentSheet onClose={mockClose} />));
  expect(preparation().request.dueTodayMinorUnits).toBe(599);
  expect(await prepare()).toMatchObject({ expected: { amount: '599' } });
  expect(mockKey).toHaveBeenCalledTimes(1);
  expect(mockClearKey).not.toHaveBeenCalled();
  expect(mockCheckout.mock.calls[1]).toEqual(mockCheckout.mock.calls[0]);
});
it('never grants access merely because Peable closes; one read on settle, then the push signal', async () => {
  jest.useFakeTimers();
  await mount();
  await acceptImmediateStart();
  await prepare();
  expect(mockCheckout).toHaveBeenCalledTimes(1);
  await act(async () => {
    mockProps?.onSettled('complete');
  });
  // Exactly one authoritative read when the sheet settles.
  expect(mockCheckout).toHaveBeenCalledTimes(2);
  expect(mockProps?.outcome).toBeNull();
  expect(mockInvalidate).not.toHaveBeenCalled();
  // No timer ever reads again.
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  expect(mockCheckout).toHaveBeenCalledTimes(2);
  mockCheckout.mockResolvedValue({ state: 'fulfilled', intentId: 'intent' });
  await emitSignal();
  expect(mockCheckout).toHaveBeenCalledTimes(3);
  expect(mockProps?.outcome).toBe('succeeded');
  expect(mockInvalidate).toHaveBeenCalledTimes(2);
  expect(mockClearKey).toHaveBeenCalledWith('account-a', binding, 'durable-key');
  // A terminal outcome stops every further read.
  await emitSignal();
  await emitFocus();
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  expect(mockCheckout).toHaveBeenCalledTimes(3);
});
it('reads exactly once per return to the app until the outcome is terminal', async () => {
  await mount();
  await acceptImmediateStart();
  await prepare();
  await act(async () => {
    mockProps?.onSettled('complete');
  });
  expect(mockCheckout).toHaveBeenCalledTimes(2);
  await emitFocus();
  expect(mockCheckout).toHaveBeenCalledTimes(3);
  await emitFocus();
  expect(mockCheckout).toHaveBeenCalledTimes(4);
  mockCheckout.mockResolvedValue({ state: 'closed', intentId: 'intent' });
  await emitFocus();
  expect(mockProps?.outcome).toBe('failed');
  await emitFocus();
  await emitSignal();
  expect(mockCheckout).toHaveBeenCalledTimes(5);
});
it('reads nothing on a signal before the sheet has settled', async () => {
  await mount();
  await acceptImmediateStart();
  await prepare();
  await emitSignal();
  await emitFocus();
  expect(mockCheckout).toHaveBeenCalledTimes(1);
});
it('never overlaps reads: a signal during a read is that read', async () => {
  await mount();
  await acceptImmediateStart();
  await prepare();
  let resolve: (value: unknown) => void = () => {};
  mockCheckout.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await act(async () => {
    mockProps?.onSettled('complete');
  });
  await emitSignal();
  await emitFocus();
  expect(mockCheckout).toHaveBeenCalledTimes(2);
  await act(async () => resolve({ state: 'pending', intentId: 'intent' }));
});
it('stops a late account A response from becoming account B checkout', async () => {
  let resolve: (value: unknown) => void = () => {};
  mockCheckout.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await mount();
  await acceptImmediateStart();
  let attempt: Promise<unknown> = Promise.resolve();
  await act(async () => {
    attempt = preparation()
      .createSession(details, { signal: new AbortController().signal })
      .catch(() => undefined);
  });
  mockUser = { ...mockUser, id: 'account-b' };
  mockSession = 'session-b';
  await act(async () => renderer.update(<PlusPaymentSheet onClose={mockClose} />));
  await act(async () => {
    resolve({ state: 'fulfilled' });
    await attempt;
  });
  expect(mockProps?.outcome).toBeNull();
  expect(mockClearKey).not.toHaveBeenCalled();
  expect(mockInvalidate).not.toHaveBeenCalled();
  expect(preparation().key).toContain('account-b');
});
it('does not offer another purchase when Oxy One or standalone access already includes Plus', async () => {
  mockIncluded = true;
  await mount();
  await acceptImmediateStart();
  expect(mockClose).toHaveBeenCalled();
  expect(mockCheckout).not.toHaveBeenCalled();
  expect(preparation().canContinue).toBe(false);
});
it('keeps signed-out review in the same SDK and makes sign-in an explicit prerequisite', async () => {
  mockPrivate = false;
  await mount();
  expect(preparation().canContinue).toBe(false);
  expect(preparation().renderAdditionalDetails).toBeDefined();
  expect(renderer.root.findByType(Checkbox).props).toMatchObject({
    checked: false,
    disabled: true,
  });
  await expect(prepare()).rejects.toThrow('plus.payment.signInRequired');
  expect(mockCheckout).not.toHaveBeenCalled();
});
it('refuses unknown URLs without opening an alternative checkout or losing the key', async () => {
  mockCheckout.mockResolvedValue({
    state: 'pending',
    checkoutUrl: 'https://checkout.peable.to/legacy',
  });
  await mount();
  await acceptImmediateStart();
  await expect(prepare()).rejects.toThrow();
  expect(window.open).not.toHaveBeenCalled();
  expect(mockClearKey).not.toHaveBeenCalled();
});
it('preserves the durable key when the session cannot be read and on dismissal', async () => {
  await mount();
  await acceptImmediateStart();
  await prepare();
  await act(async () => mockProps?.onUnavailable('unreadable'));
  expect(mockClose).toHaveBeenCalled();
  expect(mockClearKey).not.toHaveBeenCalled();
});
it('opens a requested secure page with no opener, and a native wallet through its link', async () => {
  const page = { opener: 'parent', location: { replace: jest.fn() }, close: jest.fn() };
  window.open = jest.fn().mockReturnValue(page);
  await mount();
  await acceptImmediateStart();
  await act(async () => {
    await mockProps?.openUrl?.(mockUrl, 'hosted');
  });
  expect(page.opener).toBeNull();
  expect(page.location.replace).toHaveBeenCalledWith(mockUrl);
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  await act(async () => {
    await mockProps?.openUrl?.('peable://pay?intent=pi_fixture', 'wallet');
  });
  expect(open).toHaveBeenCalled();
  open.mockRestore();
});

it('exits an authoritative review hold after settlement without granting or inventing failure', async () => {
  await mount();
  await acceptImmediateStart();
  await prepare();
  mockCheckout.mockRejectedValue(new Error('PAYMENT_REVIEW_REQUIRED'));
  await act(async () => mockProps?.onSettled('complete'));
  expect(mockToast).toHaveBeenCalledWith('plus.payment.review', { type: 'error' });
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect(mockProps?.outcome).toBeNull();
  expect(mockInvalidate).not.toHaveBeenCalled();
  expect(mockClearKey).not.toHaveBeenCalled();
});
it('recovers a submitted operation when the catalog later disables new purchases', async () => {
  mockCheckout.mockRejectedValueOnce(new Error('connection lost'));
  await mount();
  await acceptImmediateStart();
  await expect(prepare()).rejects.toThrow();
  mockAvailable = false;
  await act(async () => renderer.update(<PlusPaymentSheet onClose={mockClose} />));
  expect(preparation().canContinue).toBe(true);
  expect(await prepare()).toMatchObject({ expected: { amount: '599' } });
  expect(mockClose).not.toHaveBeenCalled();
  expect(mockKey).toHaveBeenCalledTimes(1);
});
it('refuses a duplicate Continue while the original operation is still pending', async () => {
  let resolve: (value: unknown) => void = () => {};
  mockCheckout.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await mount();
  await acceptImmediateStart();
  let first: Promise<unknown> = Promise.resolve();
  await act(async () => {
    first = preparation().createSession(details, { signal: new AbortController().signal });
  });
  await expect(prepare()).rejects.toThrow('plus.payment.pending');
  expect(mockCheckout).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolve({ state: 'pending', checkoutUrl: mockUrl });
    await first;
  });
});

it('rechecks bundle inclusion before obtaining a key or starting an order', async () => {
  mockAccess.mockResolvedValue({
    subjectAccountId: 'account-a',
    productId: 'mention',
    capabilities: [{ key: 'plus', grantIds: ['bundle-grant'] }],
  });
  await mount();
  await acceptImmediateStart();
  await expect(prepare()).rejects.toThrow();
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect(mockKey).not.toHaveBeenCalled();
  expect(mockCheckout).not.toHaveBeenCalled();
});
it('uses the approved annual offer and amount without deriving a price in the browser', async () => {
  mockOffer = {
    ...offer,
    offerId: 'mention_plus_annual',
    price: { ...offer.price, amountMinorUnits: 5750, interval: 'year' },
  };
  mockBinding = { ...binding, offerId: 'mention_plus_annual' };
  await act(async () => {
    renderer = TestRenderer.create(<PlusPaymentSheet onClose={mockClose} cadence="year" />);
  });
  await acceptImmediateStart();
  expect(preparation().request.recurring).toMatchObject({
    amountMinorUnits: 5750,
    interval: 'year',
  });
  expect(await prepare()).toMatchObject({ expected: { amount: '5750', currency: 'USD' } });
  expect(mockCheckout).toHaveBeenCalledWith(
    expect.objectContaining({ offerId: 'mention_plus_annual' }),
  );
});
it('does not grant Plus when a native browser is dismissed', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  await mount();
  await acceptImmediateStart();
  await prepare();
  await act(async () => {
    await mockProps?.openUrl?.(mockUrl, 'hosted');
  });
  expect(mockBrowser).toHaveBeenCalledWith(mockUrl);
  expect(mockProps?.outcome).toBeNull();
  expect(mockInvalidate).not.toHaveBeenCalled();
  expect(mockClearKey).not.toHaveBeenCalled();
});

it('exits an unconfigured operation after settlement without clearing its recovery key', async () => {
  await mount();
  await acceptImmediateStart();
  await prepare();
  mockCheckout.mockResolvedValue({ state: 'unconfigured', reason: 'provider_unconfigured' });
  await act(async () => mockProps?.onSettled('complete'));
  expect(mockToast).toHaveBeenCalledWith('plus.payment.unavailable', { type: 'error' });
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect(mockProps?.outcome).toBeNull();
  expect(mockClearKey).not.toHaveBeenCalled();
  expect(mockInvalidate).not.toHaveBeenCalled();
});

// ── Country selector tests ──────────────────────────────────────────────────

it('default country auto-selects from mock, enabling continue', async () => {
  await mount();
  // defaultCountryFrom mock returns 'US' → component starts with country.
  expect(mockDefaultCountryFrom).toHaveBeenCalledWith('en');
  expect(pickerProps?.selected).toBe('US');
  expect(preparation().canContinue).toBe(false); // needs review accepted
  await acceptImmediateStart();
  expect(preparation().canContinue).toBe(true);
  await expect(prepare()).resolves.toEqual({
    source: { type: 'checkout_session', id: mockSessionId, clientSecret: mockSecret },
    expected: { amount: '599', currency: 'USD' },
  });
  expect(mockCheckout).toHaveBeenCalledWith(expect.objectContaining({ country: 'US' }));
});

it.each(['US', 'ES', 'JE', 'GG', 'IM', 'GB'] as const)(
  'selecting %s via picker passes it through as country',
  async (code) => {
    // Auto-selected 'US' from defaultCountryFrom mock; picker lets us override.
    await mount();
    await acceptImmediateStart();
    // Override with a specific country.
    await act(async () => pickerProps?.onSelect(code));
    await expect(prepare()).resolves.toEqual({
      source: { type: 'checkout_session', id: mockSessionId, clientSecret: mockSecret },
      expected: { amount: '599', currency: 'USD' },
    });
    expect(mockCheckout).toHaveBeenCalledWith(expect.objectContaining({ country: code }));
  },
);

it('no country (defaultCountryFrom mock returns null) -> continue not available', async () => {
  mockDefaultCountryFrom.mockReturnValue(null);
  await mount();
  expect(pickerProps?.selected).toBeNull();
  await acceptImmediateStart();
  expect(preparation().canContinue).toBe(false);
  expect(mockCheckout).not.toHaveBeenCalled();
});

it('shows the UK country-block error message on PURCHASES_UNAVAILABLE_IN_COUNTRY', async () => {
  mockDefaultCountryFrom.mockReturnValue('GB');
  mockCheckout.mockRejectedValueOnce(
    Object.assign(new Error('Purchases are unavailable in your country yet'), {
      status: 403,
      code: 'PURCHASES_UNAVAILABLE_IN_COUNTRY',
    }),
  );
  await mount();
  await acceptImmediateStart();
  const caught = prepare();
  // The SDK shows SheetPreparationError.message via setError; outcome 'unknown'
  // keeps the sheet locked (only 'not_created' unlocks it), but is safe here
  // because Oxy blocks GB before any idempotency lookup — retry with another
  // country succeeds on the same durable key.
  const msg =
    "We can't sell to the United Kingdom yet. We'll open it as soon as our UK tax registration is done.";
  await expect(caught).rejects.toThrow(msg);
  expect(mockClearKey).not.toHaveBeenCalled();
  // The country-block error is never retried; the durable key is preserved.
  expect(mockKey).toHaveBeenCalledTimes(1);
});

it('immediate-start checkbox remains unchecked and enabled before accepting', async () => {
  await mount();
  const checkbox = renderer.root.findByType(Checkbox);
  // Checkbox should be unchecked and enabled before acceptance, regardless of country.
  expect(checkbox.props.checked).toBe(false);
  expect(checkbox.props.disabled).toBe(false);
  await acceptImmediateStart();
  expect(checkbox.props.checked).toBe(true);
  // The checkbox state is independent of the country selector; continue still triggers checkout.
  const result = await prepare();
  expect(result).toEqual({
    source: { type: 'checkout_session', id: mockSessionId, clientSecret: mockSecret },
    expected: { amount: '599', currency: 'USD' },
  });
  expect(mockCheckout).toHaveBeenCalledWith(expect.objectContaining({ country: 'US' }));
});
