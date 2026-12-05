import * as Clipboard from 'expo-clipboard';
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn().mockResolvedValue(true) }));
import TestRenderer, { act } from 'react-test-renderer';
import { LocalCheckoutPreview } from '../LocalCheckoutPreview';
import type { PeableCheckoutSheetProps } from '@peable.to/sdk/checkout/ui';
let mockContent: PeableCheckoutSheetProps;
const mockClose = jest.fn();
const mockFeedbackPlay = jest.fn();
const mockFeedbackStop = jest.fn();
jest.mock('@/hooks/useCheckoutFeedback', () => ({
  useCheckoutFeedback: () => ({ play: mockFeedbackPlay, stop: mockFeedbackStop }),
}));
jest.mock('@/components/ui/AccountAvatar', () => ({ AccountAvatar: () => null }));
jest.mock('@oxy.so/stickers/react', () => ({ useSticker: jest.fn() }));
jest.mock('@/components/common/EmptyState.bloom', () => {
  // `EmptyStateArt`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    EmptyState: 'EmptyState',
    EmptyStateArt: 'EmptyStateArt',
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
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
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
  return { ...mod, EmptyStateArt: asView(mod.EmptyStateArt) };
});
jest.mock('../LocalCheckoutCardEntry.bloom', () => {
  // `LocalCheckoutCardEntry`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ LocalCheckoutCardEntry: () => null }))() as Record<string, unknown>;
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
      // `/core`, which the importer has already loaded: the root also loads every chrome family,
      // synchronously, inside whichever test first draws this mock (seconds on a cold CI runner).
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
  return { ...mod, LocalCheckoutCardEntry: asView(mod.LocalCheckoutCardEntry) };
});
jest.mock('@peable.to/sdk/checkout/ui', () => ({
  PeableCheckoutSheet: (props: PeableCheckoutSheetProps) => {
    mockContent = props;
    return null;
  },
}));
jest.mock('@oxy.so/bloom/dialog', () => ({
  Dialog: (props: {
    children: React.ReactNode;
    header?: { largeTitle: boolean; showClose: boolean; onBack?: () => void };
    footer?: React.ReactNode;
  }) => {
    return <>{props.children}</>;
  },
}));
jest.mock('@/hooks/usePlusOffer', () => ({
  usePlusOffer: (cadence: 'month' | 'year') => ({
    offer: {
      displayName: 'Mention Plus',
      price: { currency: 'USD', amountMinorUnits: cadence === 'year' ? 5750 : 599 },
    },
  }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
let renderer: TestRenderer.ReactTestRenderer;
beforeEach(() => {
  jest.useFakeTimers();
  mockClose.mockClear();
  mockFeedbackPlay.mockClear();
  mockFeedbackStop.mockClear();
});
afterEach(() => {
  act(() => renderer?.unmount());
  jest.useRealTimers();
});
function mount(
  scenario: 'subscription' | 'physical' | 'trial' = 'subscription',
  authorize?: () => Promise<'authorized' | 'cancelled'>,
  outcome: 'success' | 'failure' | 'loading' = 'success',
) {
  act(() => {
    renderer = TestRenderer.create(
      <LocalCheckoutPreview
        cadence="month"
        customer={{ kind: 'account', email: 'fixture@example.test' }}
        scenario={scenario}
        outcome={outcome}
        onClose={mockClose}
        authorize={authorize}
      />,
    );
  });
}
it('separates a zero-due trial preview from its future recurring payment without inventing a Mention trial', () => {
  mount('trial');
  expect(mockContent.request.dueTodayMinorUnits).toBe(0);
  expect(mockContent.request.recurring).toMatchObject({ amountMinorUnits: 599, interval: 'month' });
  expect(mockContent.request.recurring?.startsOn).toBeTruthy();
  expect(mockContent.request.merchant).not.toBe('Mention');
  expect(mockContent.request.requiresShipping).toBe(false);
});
it('keeps subscription and physical requirements separate', () => {
  mount();
  expect(mockContent.request.requiresShipping).toBe(false);
  expect(mockContent.request.dueTodayMinorUnits).toBe(599);
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        cadence="month"
        scenario="physical"
        outcome="success"
        onClose={mockClose}
      />,
    ),
  );
  expect(mockContent.request.requiresShipping).toBe(true);
  expect(mockContent.request.recurring).toBeUndefined();
});
it('keeps only opted-in masked card metadata for this mounted session and preserves draft on Back', () => {
  mount();
  const card = { id: 'demo', brand: 'Visa' as const, last4: '4242', saveForLater: true };
  act(() => mockContent.onCard(card));
  expect(mockContent.savedCards).toEqual([card]);
  expect(Object.keys(mockContent.savedCards[0]).sort()).toEqual([
    'brand',
    'id',
    'last4',
    'saveForLater',
  ]);
  act(() => mockContent.onStep('contact'));
  act(() => mockContent.onDraft({ ...mockContent.draft, email: 'edited@example.test' }));
  act(() => mockContent.onBack());
  expect(mockContent.step).toBe('review');
  expect(mockContent.draft.email).toBe('edited@example.test');
  act(() => renderer.unmount());
  mount();
  expect(mockContent.savedCards).toEqual([]);
  expect(mockContent.draft.card).toBeNull();
});
it('simulates completion only after required details and honors optional authorization cancellation', async () => {
  const authorize = jest.fn().mockResolvedValue('cancelled');
  mount('subscription', authorize);
  await act(async () => mockContent.onAuthorize());
  expect(authorize).not.toHaveBeenCalled();
  act(() => mockContent.onCard({ id: 'test', brand: 'Visa', last4: '4242', saveForLater: false }));
  await act(async () => mockContent.onAuthorize());
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(mockContent.step).toBe('review');
  authorize.mockResolvedValue('authorized');
  await act(async () => {
    mockContent.onAuthorize();
    mockContent.onAuthorize();
  });
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(mockContent.step).toBe('processing');
  expect(mockContent.resultIllustration).toBeUndefined();
  act(() => jest.advanceTimersByTime(1000));
  expect(mockContent.step).toBe('success');
  expect(mockContent.resultIllustration).toMatchObject({ props: { name: 'commerce' } });
});
it('does not update after a pending authorization resolves following dismissal', async () => {
  let finish: ((value: 'authorized') => void) | undefined;
  mount(
    'subscription',
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() => mockContent.onCard({ id: 'test', brand: 'Visa', last4: '4242', saveForLater: false }));
  act(() => mockContent.onAuthorize());
  act(() => renderer.unmount());
  const schedule = jest.spyOn(global, 'setTimeout');
  await act(async () => finish?.('authorized'));
  expect(schedule.mock.calls.some(([, delay]) => delay === 1000)).toBe(false);
  schedule.mockRestore();
  expect(mockContent.step).toBe('processing');
});

it('restores the logo then closes once after accessible success, cancelling on dismissal', async () => {
  mount();
  act(() => mockContent.onCard({ id: 'test', brand: 'Visa', last4: '4242', saveForLater: false }));
  await act(async () => mockContent.onAuthorize());
  act(() => jest.advanceTimersByTime(1000));
  expect(mockContent.step).toBe('success');
  act(() => jest.advanceTimersByTime(1499));
  expect(mockClose).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1));
  expect(mockContent.brandState).toBe('idle');
  act(() => mockContent.onClose());
  act(() => jest.advanceTimersByTime(300));
  expect(mockClose).toHaveBeenCalledTimes(1);
});

it('closes automatically only after the complete success presentation', async () => {
  mount();
  act(() => mockContent.onCard({ id: 'test', brand: 'Visa', last4: '4242', saveForLater: false }));
  await act(async () => mockContent.onAuthorize());
  act(() => jest.advanceTimersByTime(1000));
  act(() => jest.advanceTimersByTime(1800));
  expect(mockClose).toHaveBeenCalledTimes(1);
  act(() => jest.advanceTimersByTime(10000));
  expect(mockClose).toHaveBeenCalledTimes(1);
});
it('keeps failures open for retry and cancels completion when navigating away', async () => {
  mount('subscription', undefined, 'failure');
  act(() => mockContent.onCard({ id: 'test', brand: 'Visa', last4: '4242', saveForLater: false }));
  await act(async () => mockContent.onAuthorize());
  act(() => jest.advanceTimersByTime(1000));
  expect(mockContent.step).toBe('failure');
  expect(mockContent.resultIllustration).toMatchObject({ props: { name: 'unavailable' } });
  act(() => jest.advanceTimersByTime(10000));
  expect(mockClose).not.toHaveBeenCalled();
  act(() => renderer.unmount());
  mount();
  act(() => mockContent.onCard({ id: 'test', brand: 'Visa', last4: '4242', saveForLater: false }));
  await act(async () => mockContent.onAuthorize());
  act(() => jest.advanceTimersByTime(1000));
  act(() => mockContent.onStep('review'));
  act(() => jest.advanceTimersByTime(1800));
  expect(mockClose).not.toHaveBeenCalled();
});
it('ignores dismissal while processing and allows it after a terminal result', async () => {
  let finish: ((value: 'authorized') => void) | undefined;
  mount(
    'subscription',
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() => mockContent.onCard({ id: 'test', brand: 'Visa', last4: '4242', saveForLater: false }));
  act(() => mockContent.onAuthorize());
  act(() => mockContent.onClose());
  act(() => mockContent.onBack());
  expect(mockClose).not.toHaveBeenCalled();
  expect(mockContent.step).toBe('processing');
  await act(async () => finish?.('authorized'));
  act(() => jest.advanceTimersByTime(1000));
  expect(mockContent.step).toBe('success');
  act(() => mockContent.onClose());
  expect(mockClose).toHaveBeenCalledTimes(1);
});

it('requires guest contact and never fabricates account methods, while explicit account preview has only masked fixtures', () => {
  mount();
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        cadence="month"
        scenario="subscription"
        outcome="success"
        onClose={mockClose}
        key="guest"
        customer={{ kind: 'guest' }}
      />,
    ),
  );
  expect(mockContent.draft.email).toBe('');
  expect(mockContent.savedCards).toEqual([]);
  act(() => mockContent.onAuthorize());
  expect(mockContent.step).toBe('review');
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        cadence="month"
        scenario="subscription"
        outcome="success"
        onClose={mockClose}
        key="account"
        customer={{ kind: 'account', email: 'real@example.test' }}
      />,
    ),
  );
  expect(mockContent.draft.email).toBe('real@example.test');
  expect(mockContent.savedCards).toEqual([]);
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        cadence="month"
        scenario="subscription"
        outcome="success"
        onClose={mockClose}
        key="preview"
        customer={{ kind: 'account', simulated: true }}
      />,
    ),
  );
  expect(mockContent.draft.email).toBe('');
  expect(mockContent.savedCards.map((card) => card.last4)).toEqual(['4242', '4444']);
});

it('requires contact only for guests and passes a controlled account summary without asserting email ownership', () => {
  mount();
  expect(mockContent.request.requiresContact).toBe(false);
  expect(mockContent.accountSummary).toBeDefined();
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        key="guest"
        cadence="month"
        scenario="subscription"
        outcome="success"
        onClose={mockClose}
        customer={{ kind: 'guest' }}
      />,
    ),
  );
  expect(mockContent.request.requiresContact).toBe(true);
  expect(mockContent.accountSummary).toBeUndefined();
  expect(mockContent.draft.email).toBe('');
});
it('keeps bank/provider and nonpayable external wallet choices controlled, with balance available only in explicit account preview', () => {
  mount();
  act(() => mockContent.onMethod?.('bank'));
  expect(mockContent.step).toBe('method');
  const bank = mockContent.methodDetails;
  if (bank?.kind !== 'provider') throw new Error('Expected provider detail');
  act(() => bank.onContinue());
  expect(mockContent.draft.paymentSelection).toMatchObject({ method: 'bank', detail: undefined });
  act(() => mockContent.onMethod?.('faircoin'));
  const external = mockContent.methodDetails;
  if (external?.kind !== 'faircoin') throw new Error('Expected FairCoin detail');
  expect(external.wallet).toMatchObject({ state: 'unavailable', canPay: false });
  expect(external.wallet?.balanceLabel).toBeUndefined();
  expect(mockContent.accountSummary?.supportingRows?.[0]?.value).toBe(
    'plus.checkout.rail.balanceUnavailable',
  );
  expect(external.external?.payload).toBe('PEABLE_LOCAL_PREVIEW_NOT_A_PAYMENT');
  act(() => external.external?.onOpen());
  expect(mockContent.methodDetails).toMatchObject({ view: 'external' });
  act(() => external.external?.onSelect());
  expect(mockContent.draft.paymentSelection).toMatchObject({
    method: 'faircoin',
    id: 'faircoin-external',
  });
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        key="demo"
        cadence="month"
        scenario="subscription"
        outcome="success"
        onClose={mockClose}
        customer={{ kind: 'account', simulated: true }}
      />,
    ),
  );
  act(() => mockContent.onMethod?.('faircoin'));
  const wallet = mockContent.methodDetails;
  if (wallet?.kind !== 'faircoin') throw new Error('Expected FairCoin detail');
  expect(wallet.wallet).toBeDefined();
  act(() => wallet.wallet?.onSelect?.());
  expect(mockContent.draft.paymentSelection).toMatchObject({
    method: 'faircoin',
    id: 'faircoin-wallet',
  });
});

it('emits result feedback once per actual completion and stops it when closed', async () => {
  mount();
  act(() =>
    mockContent.onCard({ id: 'audio-card', brand: 'Visa', last4: '4242', saveForLater: false }),
  );
  await act(async () => {
    mockContent.onAuthorize();
    mockContent.onAuthorize();
  });
  expect(mockFeedbackPlay).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1000));
  expect(mockFeedbackPlay.mock.calls).toEqual([['success', 1]]);
  act(() => mockContent.onStep('review'));
  expect(mockFeedbackPlay).toHaveBeenCalledTimes(1);
  act(() => mockContent.onClose());
  expect(mockFeedbackStop).toHaveBeenCalledTimes(1);
});
it('keeps external and wallet top-up navigation local, with a distinct nonpayable receive payload and explicit fixture-only balance updates', () => {
  mount();
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        key="topup"
        incomingFunds
        cadence="month"
        scenario="subscription"
        outcome="success"
        onClose={mockClose}
        customer={{ kind: 'account', simulated: true }}
      />,
    ),
  );
  act(() => mockContent.onMethod?.('faircoin'));
  const choice = mockContent.methodDetails;
  if (choice?.kind !== 'faircoin') throw new Error('Expected FairCoin detail');
  act(() => choice.external?.onOpen());
  expect(mockContent.methodDetails).toMatchObject({ view: 'external' });
  act(() => mockContent.onBack());
  expect(mockContent.methodDetails).toMatchObject({ view: 'choices' });
  act(() => choice.wallet?.onOpen());
  expect(mockContent.methodDetails).toMatchObject({ view: 'wallet' });
  act(() => choice.wallet?.topUp?.onOpen());
  const topup = mockContent.methodDetails;
  if (topup?.kind !== 'faircoin') throw new Error('Expected FairCoin detail');
  expect(topup.view).toBe('topup');
  expect(topup.wallet?.topUp?.payload).toBe('PEABLE_LOCAL_WALLET_TOPUP_PREVIEW_NOT_PAYABLE');
  expect(topup.wallet?.topUp?.payload).not.toBe(topup.external?.payload);
  expect(topup.wallet?.balanceLabel).toBe('25 FAIR');
  expect(topup.wallet?.topUp?.notice).toBeUndefined();
  act(() => jest.advanceTimersByTime(1999));
  expect(mockContent.methodDetails).toMatchObject({ wallet: { balanceLabel: '25 FAIR' } });
  act(() => jest.advanceTimersByTime(1));
  expect(mockContent.methodDetails).toMatchObject({
    wallet: { balanceLabel: '150 FAIR', remainingLabel: '138 FAIR' },
  });
  act(() => jest.advanceTimersByTime(4000));
  expect(mockContent.methodDetails).toMatchObject({ wallet: { balanceLabel: '150 FAIR' } });
  act(() => mockContent.onBack());
  expect(mockContent.methodDetails).toMatchObject({ view: 'wallet' });
  act(() => mockContent.onBack());
  expect(mockContent.methodDetails).toMatchObject({ view: 'choices' });
  expect(mockContent.draft.paymentSelection).toBeNull();
});

it('keeps installments eligible only for the physical fixture and separates due today from the full order total', () => {
  mount();
  expect(mockContent.request.paymentMethods).not.toContain('installments');
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        key="physical-plan"
        cadence="month"
        scenario="physical"
        outcome="success"
        onClose={mockClose}
        customer={{ kind: 'account', simulated: true }}
      />,
    ),
  );
  expect(mockContent.request.paymentMethods).toContain('installments');
  act(() => mockContent.onMethod?.('installments'));
  const plan = mockContent.methodDetails;
  if (plan?.kind !== 'installments') throw new Error('Expected installment detail');
  expect(plan.schedule.map((payment) => payment.amountLabel)).toEqual([
    '$7.00',
    '$7.00',
    '$7.00',
    '$7.00',
  ]);
  act(() => plan.onSelect());
  expect(mockContent.request.dueTodayMinorUnits).toBe(700);
  expect(mockContent.request.totalMinorUnits).toBe(2800);
  expect(mockContent.request.items[0].amountMinorUnits).toBe(2800);
  expect(mockContent.request.recurring).toBeUndefined();
  act(() => mockContent.onCard({ id: 'test', brand: 'Visa', last4: '4242', saveForLater: false }));
  expect(mockContent.request.dueTodayMinorUnits).toBe(2800);
});
it('makes slow confirmation finite without allowing UI dismissal or navigation during processing', async () => {
  mount('subscription', undefined, 'loading');
  act(() => mockContent.onCard({ id: 'test', brand: 'Visa', last4: '4242', saveForLater: false }));
  await act(async () => mockContent.onAuthorize());
  act(() => mockContent.onClose());
  act(() => mockContent.onBack());
  act(() => mockContent.onStep('review'));
  act(() => jest.advanceTimersByTime(7999));
  expect(mockContent.step).toBe('processing');
  expect(mockClose).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1));
  expect(mockContent.step).toBe('success');
});

it('uses coherent tender fixtures, keeps a free trial free, and blocks insufficient wallet balance until one configured incoming-funds event', () => {
  mount('trial');
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        key="free"
        cadence="month"
        scenario="trial"
        outcome="success"
        onClose={mockClose}
        customer={{ kind: 'account', simulated: true }}
      />,
    ),
  );
  act(() => mockContent.onMethod?.('faircoin'));
  expect(mockContent.methodDetails).toMatchObject({
    amountLabel: '0 FAIR',
    wallet: { balanceLabel: '25 FAIR', remainingLabel: '25 FAIR', canPay: true },
  });
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        key="yearly"
        cadence="year"
        scenario="subscription"
        outcome="success"
        onClose={mockClose}
        incomingFunds
        customer={{ kind: 'account', simulated: true }}
      />,
    ),
  );
  act(() => mockContent.onMethod?.('faircoin'));
  const details = mockContent.methodDetails;
  if (details?.kind !== 'faircoin') throw new Error('Expected FairCoin detail');
  expect(details).toMatchObject({
    amountLabel: '115 FAIR',
    wallet: { canPay: false, amountNeededLabel: '90 FAIR' },
  });
  act(() => details.wallet?.onSelect?.());
  expect(mockContent.draft.paymentSelection).toBeNull();
  act(() => details.wallet?.topUp?.onOpen());
  act(() => jest.advanceTimersByTime(2000));
  expect(mockContent.methodDetails).toMatchObject({
    wallet: { balanceLabel: '150 FAIR', remainingLabel: '35 FAIR', canPay: true },
  });
  act(() => mockContent.onBack());
  const updated = mockContent.methodDetails;
  if (updated?.kind !== 'faircoin') throw new Error('Expected FairCoin detail');
  act(() => updated.wallet?.topUp?.onOpen());
  act(() => jest.advanceTimersByTime(2000));
  expect(mockContent.methodDetails).toMatchObject({ wallet: { balanceLabel: '150 FAIR' } });
});
it('cancels configured incoming funds when the receive view is no longer shown', () => {
  mount();
  act(() =>
    renderer.update(
      <LocalCheckoutPreview
        key="cancel-arrival"
        cadence="month"
        scenario="subscription"
        outcome="success"
        incomingFunds
        onClose={mockClose}
        customer={{ kind: 'account', simulated: true }}
      />,
    ),
  );
  act(() => mockContent.onMethod?.('faircoin'));
  const details = mockContent.methodDetails;
  if (details?.kind !== 'faircoin') throw new Error('Expected FairCoin detail');
  act(() => details.wallet?.topUp?.onOpen());
  act(() => jest.advanceTimersByTime(1000));
  act(() => mockContent.onStep('review'));
  act(() => jest.advanceTimersByTime(3000));
  expect(mockContent.methodDetails).toMatchObject({ wallet: { balanceLabel: '25 FAIR' } });
});

it('uses the chosen provider plan and invalidates it when merchant eligibility changes', () => {
  const preferences = {
    enabled: true,
    families: ['pay_in_3', 'pay_later'] as const,
    minMinorUnits: 1000,
    maxMinorUnits: 100000,
    countries: ['US'],
    currencies: ['USD'],
    purchaseKinds: ['one_time'] as const,
    message: '',
    terms: '',
  };
  const props = {
    cadence: 'month' as const,
    scenario: 'physical' as const,
    outcome: 'success' as const,
    onClose: mockClose,
    merchantInstallmentPreferences: preferences,
  };
  act(() => {
    renderer = TestRenderer.create(<LocalCheckoutPreview {...props} />);
  });
  act(() => mockContent.onMethod?.('installments'));
  let details = mockContent.methodDetails;
  if (details?.kind !== 'installments') throw new Error('Expected plans');
  expect(details.quote?.payments.map((payment) => payment.amountMinorUnits)).toEqual([
    934, 933, 933,
  ]);
  expect(details.quote?.payments[0]?.dueOn).toBe('2026-11-03');
  const choosePlan = details.onPlan;
  act(() => choosePlan?.('pay_later'));
  details = mockContent.methodDetails;
  if (details?.kind !== 'installments') throw new Error('Expected deferred plan');
  expect(details.quote?.dueTodayMinorUnits).toBe(0);
  act(() => details.onSelect());
  expect(mockContent.request.dueTodayMinorUnits).toBe(0);
  expect(mockContent.request.totalMinorUnits).toBe(2800);
  act(() => {
    renderer.update(
      <LocalCheckoutPreview
        {...props}
        merchantInstallmentPreferences={{ ...preferences, enabled: false }}
      />,
    );
  });
  expect(mockContent.request.paymentMethods).not.toContain('installments');
  expect(mockContent.draft.paymentSelection).toBeNull();
  expect(mockContent.request.dueTodayMinorUnits).toBe(2800);
});
it('does not let a pending provider decision become an approved payment selection', () => {
  act(() => {
    renderer = TestRenderer.create(
      <LocalCheckoutPreview
        cadence="month"
        scenario="physical"
        outcome="success"
        onClose={mockClose}
        previewInstallmentDecision="pending"
      />,
    );
  });
  act(() => mockContent.onMethod?.('installments'));
  const details = mockContent.methodDetails;
  if (details?.kind !== 'installments') throw new Error('Expected plans');
  expect(details.state).toBe('pending');
  act(() => details.onSelect());
  expect(mockContent.draft.paymentSelection).toBeNull();
});

it('waits for an external transfer observation and confirms without a second pay click', () => {
  act(() => {
    renderer = TestRenderer.create(
      <LocalCheckoutPreview
        cadence="month"
        scenario="subscription"
        outcome="success"
        customer={{ kind: 'account' }}
        incomingFunds
        onClose={mockClose}
      />,
    );
  });
  act(() => mockContent.onMethod?.('faircoin'));
  const details = mockContent.methodDetails;
  if (details?.kind !== 'faircoin') throw new Error('Expected FAIR methods');
  act(() => details.external?.onOpen());
  expect(mockContent.brandState).toBe('loading');
  expect(mockContent.methodDetails).toMatchObject({
    view: 'external',
    external: {
      state: 'awaiting',
      payload: 'PEABLE_LOCAL_PREVIEW_NOT_A_PAYMENT',
      addressLabel: 'PEABLE_LOCAL_PREVIEW_NOT_A_PAYMENT',
    },
  });
  act(() => jest.advanceTimersByTime(2000));
  expect(mockContent.step).toBe('processing');
  act(() => mockContent.onClose());
  expect(mockClose).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1000));
  expect(mockContent.step).toBe('processing');
  act(() => jest.advanceTimersByTime(1000));
  expect(mockContent.step).toBe('success');
  expect(mockFeedbackPlay).toHaveBeenCalledTimes(1);
});
it('cancels a waiting transfer when returning to methods and never treats topup as a payment', () => {
  act(() => {
    renderer = TestRenderer.create(
      <LocalCheckoutPreview
        cadence="month"
        scenario="subscription"
        outcome="success"
        customer={{ kind: 'account' }}
        incomingFunds
        onClose={mockClose}
      />,
    );
  });
  act(() => mockContent.onMethod?.('faircoin'));
  const details = mockContent.methodDetails;
  if (details?.kind !== 'faircoin') throw new Error('Expected FAIR methods');
  act(() => details.external?.onOpen());
  act(() => mockContent.onBack());
  act(() => jest.advanceTimersByTime(6000));
  expect(mockContent.step).toBe('method');
  expect(mockContent.methodDetails).toMatchObject({ view: 'choices' });
  expect(mockFeedbackPlay).not.toHaveBeenCalled();
});
it('advances from a chosen method through missing details to explicit confirmation without paying', () => {
  mount('physical');
  act(() => mockContent.onMethod?.('bank'));
  const bank = mockContent.methodDetails;
  if (bank?.kind !== 'provider') throw new Error('Expected bank');
  act(() => bank.onContinue());
  expect(mockContent.step).toBe('shipping');
  act(() =>
    mockContent.onContinue?.({
      ...mockContent.draft,
      shipping: {
        name: 'Alex Rivera',
        address: '1 Test Lane',
        city: 'Test City',
        postalCode: '10001',
        country: 'US',
      },
      delivery: 'standard',
    }),
  );
  expect(mockContent.step).toBe('confirmation');
  expect(mockFeedbackPlay).not.toHaveBeenCalled();
  expect(mockClose).not.toHaveBeenCalled();
});
it('collects guest and physical details before starting an external transfer observation', () => {
  act(() => {
    renderer = TestRenderer.create(
      <LocalCheckoutPreview
        cadence="month"
        scenario="physical"
        outcome="success"
        customer={{ kind: 'guest' }}
        incomingFunds
        onClose={mockClose}
      />,
    );
  });
  act(() => mockContent.onMethod?.('faircoin'));
  const details = mockContent.methodDetails;
  if (details?.kind !== 'faircoin') throw new Error('Expected FAIR methods');
  act(() => details.external?.onOpen());
  expect(mockContent.step).toBe('contact');
  act(() => jest.advanceTimersByTime(6000));
  expect(mockContent.step).toBe('contact');
  expect(mockFeedbackPlay).not.toHaveBeenCalled();
  act(() => mockContent.onContinue?.({ ...mockContent.draft, email: 'guest@example.test' }));
  expect(mockContent.step).toBe('shipping');
  act(() =>
    mockContent.onContinue?.({
      ...mockContent.draft,
      shipping: {
        name: 'Guest',
        address: '1 Test Lane',
        city: 'Test City',
        postalCode: '10001',
        country: 'US',
      },
      delivery: 'standard',
    }),
  );
  expect(mockContent.step).toBe('method');
  expect(mockContent.brandState).toBe('loading');
  expect(mockContent.methodDetails).toMatchObject({
    view: 'external',
    external: { state: 'awaiting' },
  });
  act(() => jest.advanceTimersByTime(2000));
  expect(mockContent.step).toBe('processing');
});

it('uses explicit inclusive tax fixture totals without adding tax to the quoted amount', () => {
  mount('subscription');
  expect(mockContent.request.tax).toEqual({
    subtotalMinorUnits: 557,
    taxMinorUnits: 42,
    totalMinorUnits: 599,
    inclusive: true,
  });
  expect(mockContent.request.dueTodayMinorUnits).toBe(599);
});

it('copies the complete external address represented by the QR without masking it', async () => {
  mount();
  act(() => mockContent.onMethod?.('faircoin'));
  const details = mockContent.methodDetails;
  if (details?.kind !== 'faircoin' || !details.external)
    throw new Error('Expected external method');
  expect(details.external.addressLabel).toBe(details.external.payload);
  await details.external.onCopy?.(details.external.addressLabel);
  expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith('PEABLE_LOCAL_PREVIEW_NOT_A_PAYMENT');
});
