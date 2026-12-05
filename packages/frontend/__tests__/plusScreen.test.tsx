jest.mock('@oxy.so/bloom/typography', () => {
  const text = ({ children }: { children: React.ReactNode }) => <span>{children}</span>;
  return {
    ...jest.requireActual('@oxy.so/bloom/typography'),
    Text: text,
    Title: text,
    Subtitle: text,
  };
});
jest.mock('@/hooks/useCheckoutConfiguration', () => ({
  useCheckoutConfiguration: () => undefined,
}));
let mockFeatures: { enforced: boolean; goldCheckEnabled?: boolean } | undefined;
jest.mock('@/hooks/useMentionPlusFeatures', () => ({ useMentionPlusFeatures: () => mockFeatures }));
let mockPreparedProps: { review: unknown; operationKey: string; onClose(): void } | null = null;
let mockDevelopment = false;
let mockUserId: string | undefined;
let mockSessionId: string | undefined;
jest.mock('@/lib/payments/checkoutPreview', () => ({
  isLocalCheckoutPreview: () => mockDevelopment,
}));
jest.mock('@/components/payments/PreparedPlusCheckout.bloom', () => ({
  PreparedPlusCheckout: (props: typeof mockPreparedProps) => {
    mockPreparedProps = props;
    return null;
  },
}));
// These tests exercise page/binding policy, not the SDK transport. Fail on any
// unexpected transport construction rather than loading its browser-only ESM.
jest.mock('@peable.to/sdk/checkout', () => ({
  createPeableCheckout: () => {
    throw new Error('Unexpected payer transport in policy test');
  },
}));

jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: jest.fn(),
}));
jest.mock('@/lib/navigation/router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ setParams: jest.fn() }),
}));
jest.mock('@/components/payments/MerchantInstallmentSettings.bloom', () => {
  // `MerchantInstallmentSettings`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    MerchantInstallmentSettings: () => null,
  }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, MerchantInstallmentSettings: asView(mod.MerchantInstallmentSettings) };
});
jest.mock('@/components/payments/CheckoutPreviewBadge.bloom', () => {
  // `CheckoutPreviewBadge`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    CheckoutPreviewBadge: () => null,
  }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, CheckoutPreviewBadge: asView(mod.CheckoutPreviewBadge) };
});
import TestRenderer, { act } from 'react-test-renderer';
import type { SubscriptionPriceValue } from '@oxy.so/bloom/subscription-plans';
import PlusScreen from '@/app/(app)/plus';

let mockOffer: {
  productId?: string;
  offerId?: string;
  offerVersion?: number;
  displayName: string;
  price: { amountMinorUnits: number; currency: string; interval: string };
} | null = null;
let mockCadence: string | undefined;
let mockDisplayCurrency = 'USD';
let mockPurchaseAvailable = true;
let mockFailed = false;
const mockFormatUsd = jest.fn(() => 'Approx. 12 FAIR');
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: mockUserId ? { id: mockUserId } : undefined }),
  useOxy: () => ({ activeSessionId: mockSessionId }),
  useDisplayPrice: () => ({ currency: mockDisplayCurrency, formatUsd: mockFormatUsd }),
}));
jest.mock('@/hooks/usePlusOffer', () => ({
  usePlusOffer: (cadence: string) => {
    mockCadence = cadence;
    return { offer: mockOffer, purchaseAvailable: mockPurchaseAvailable, failed: mockFailed };
  },
}));
let mockCadenceProps: { value: string; onValueChange(value: string): void };
jest.mock('@oxy.so/bloom/segmented-control', () => ({
  ...jest.requireActual('@oxy.so/bloom/segmented-control'),
  SegmentedControl: (props: typeof mockCadenceProps & { children: React.ReactNode }) => {
    if ('label' in props && props.label === 'plus.payment.cadenceLabel') mockCadenceProps = props;
    return <>{props.children}</>;
  },
  SegmentedControlItem: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SegmentedControlItemText: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
const mockPaymentDialog = jest.fn();
let mockPrimary: { children: string; disabled: boolean; onPress(): void };
let mockPrice: SubscriptionPriceValue | undefined;
let mockGroupTitles: string[] = [];
jest.mock('@oxy.so/bloom/button', () => ({
  ...jest.requireActual('@oxy.so/bloom/button'),
  Button: (props: typeof mockPrimary) => {
    if (props.children !== 'plus.exploreOxyOne') mockPrimary = props;
    return (
      <button type="button" disabled={props.disabled} onClick={props.onPress}>
        {props.children}
      </button>
    );
  },
}));
jest.mock('@oxy.so/bloom/grouped-section', () => ({
  ...jest.requireActual('@oxy.so/bloom/grouped-section'),
  GroupedSection: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
  GroupedSectionItem: ({ title, description }: { title: string; description?: string }) => {
    mockGroupTitles.push(title);
    return (
      <article>
        {title}
        {description}
      </article>
    );
  },
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { estimate?: string }) =>
      options?.estimate ? `${key}:${options.estimate}` : key,
    i18n: { language: 'en' },
  }),
}));
jest.mock('@/components/payments/PlusPaymentSheet', () => ({
  PlusPaymentSheet: (props: unknown) => {
    mockPaymentDialog(props);
    return null;
  },
}));
jest.mock('@oxy.so/bloom/subscription-plans', () => ({
  ...jest.requireActual('@oxy.so/bloom/subscription-plans'),
  SubscriptionPrice: (props: SubscriptionPriceValue) => {
    mockPrice = props;
    return <span>{props.amount}</span>;
  },
}));
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'),
  PageHeader: () => null,
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { primary: '#000' } }),
}));

/** /plus opens checkout without inventing or substituting a commercial price. */
it('preserves production coming-soon gating before payment activation', () => {
  mockPurchaseAvailable = false;
  mockPaymentDialog.mockClear();
  act(() => {
    TestRenderer.create(<PlusScreen />);
  });
  expect(mockGroupTitles).toContain('plus.freeBenefitSocial');

  act(() => mockPrimary.onPress());
  expect(mockPrimary.children).toBe('plus.payment.comingSoon');
  expect(mockPrimary.disabled).toBe(true);
  expect(mockPaymentDialog).not.toHaveBeenCalled();
  mockPurchaseAvailable = true;
});

it('displays the exact published offer price instead of a static bundle price', () => {
  mockOffer = {
    displayName: 'Mention Plus',
    price: { amountMinorUnits: 2999, currency: 'USD', interval: 'month' },
  };
  act(() => {
    TestRenderer.create(<PlusScreen />);
  });
  expect(mockPrice).toMatchObject({
    amount: 29.99,
    description: 'Mention Plus',
  });
});

it('defaults monthly, passes the selected annual offer to the sheet and locks cadence while open', () => {
  act(() => {
    TestRenderer.create(<PlusScreen />);
  });
  expect(mockCadence).toBe('month');
  act(() => mockCadenceProps.onValueChange('year'));
  expect(mockCadence).toBe('year');
  act(() => mockPrimary.onPress());
  expect(mockPaymentDialog.mock.calls.at(-1)?.[0].cadence).toBe('year');
  act(() => mockCadenceProps.onValueChange('month'));
  expect(mockCadence).toBe('year');
});

it('shows the shared currency estimate without replacing the approved USD price', () => {
  mockDisplayCurrency = 'FAIR';
  mockOffer = {
    displayName: 'Mention Plus',
    price: { amountMinorUnits: 599, currency: 'USD', interval: 'month' },
  };
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(<PlusScreen />);
  });
  expect(mockFormatUsd).toHaveBeenCalledWith(599);
  expect(mockPrice).toMatchObject({ amount: 5.99, currency: 'USD' });
  expect(JSON.stringify(renderer?.toJSON())).toContain('Approx. 12 FAIR');
});

it('keeps an actual catalogue request failure distinct from a planned launch', () => {
  mockFailed = true;
  mockPurchaseAvailable = false;
  mockOffer = null;
  act(() => {
    TestRenderer.create(<PlusScreen />);
  });
  expect(mockPrimary.children).toBe('plus.payment.pricingUnavailable');
  expect(mockPrimary.disabled).toBe(true);
  mockFailed = false;
  mockPurchaseAvailable = true;
});

it('opens captured review synchronously and removes it when account/session changes', () => {
  mockDevelopment = true;
  mockUserId = 'account-a';
  mockSessionId = 'session-a';
  mockOffer = {
    productId: 'mention',
    offerId: 'monthly',
    offerVersion: 1,
    displayName: 'Mention Plus',
    price: { amountMinorUnits: 599, currency: 'USD', interval: 'month' },
  };
  let tree: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    tree = TestRenderer.create(<PlusScreen />);
  });
  act(() => mockPrimary.onPress());
  expect(mockPreparedProps?.review).toMatchObject({ amountMinorUnits: 599, interval: 'month' });
  const earlierKey = mockPreparedProps?.operationKey;
  mockUserId = 'account-b';
  mockSessionId = 'session-b';
  mockPreparedProps = null;
  act(() => tree?.update(<PlusScreen />));
  expect(mockPreparedProps).toBeNull();
  act(() => mockPrimary.onPress());
  expect((mockPreparedProps as { operationKey: string } | null)?.operationKey).not.toBe(earlierKey);
  act(() => tree?.unmount());
  mockDevelopment = false;
  mockUserId = undefined;
  mockSessionId = undefined;
});

it('offers only Plus: no Free plan, no plan selector, and month/year cadence', () => {
  mockGroupTitles = [];
  mockOffer = null;
  let tree: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    tree = TestRenderer.create(<PlusScreen />);
  });
  const labels = tree?.root
    .findAll((node) => typeof node.props.label === 'string' && node.props.type === 'radio')
    .map((node) => node.props.label);
  expect(labels).toEqual(['plus.payment.cadenceLabel']);
  const cadenceItems = tree?.root.findAll(
    (node) => node.props.value === 'month' || node.props.value === 'year',
  );
  expect(new Set(cadenceItems?.map((node) => node.props.value))).toEqual(
    new Set(['month', 'year']),
  );
  const screen = JSON.stringify(tree?.toJSON());
  expect(screen).toContain('Plus');
  expect(screen).not.toContain('plus.planFree');
  expect(screen).not.toContain('plus.freeSubtitle');
  expect(mockGroupTitles).toEqual(['plus.freeBenefitSocial']);
  expect(mockPrimary.children).toBe('plus.subscribe');
  act(() => tree?.unmount());
});

it('lists the active tools and the cosmetic gold check on the Plus plan', () => {
  mockFeatures = { enforced: true, goldCheckEnabled: true };
  mockGroupTitles = [];
  let tree: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    tree = TestRenderer.create(<PlusScreen />);
  });
  expect(mockGroupTitles).toEqual([
    'plus.freeBenefitSocial',
    'plus.benefitInsights',
    'plus.benefitSchedule',
    'plus.benefitEdit',
    'plus.benefitVideo',
    'settings.appearance.goldReputationCheck.title',
  ]);
  act(() => tree?.unmount());
  mockFeatures = undefined;
});
