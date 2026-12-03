import { Button } from '@oxy.so/bloom/button';
import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import { PlusSettingsPage } from '../plus.bloom';

const mockCancel = jest.fn().mockResolvedValue({ cancelAtPeriodEnd: true });
const mockWithdraw = jest.fn().mockResolvedValue(undefined);
const mockSource = {
  sourceId: 'standalone-1',
  status: 'active',
  period: { start: '2026-12-02T00:00:00.000Z', end: '2027-01-02T00:00:00.000Z' },
  canCancel: true,
  cancelAtPeriodEnd: false,
  offers: [
    {
      origin: 'individual',
      offerId: 'mention_plus_monthly',
      displayName: 'Mention Plus',
      products: [{ id: 'mention' }],
    },
  ],
};

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'payer' },
    canUsePrivateApi: true,
    oxyServices: { billing: { cancelProductSubscriptionWithStatus: mockCancel } },
  }),
  useOxy: () => ({ activeSessionId: 'session' }),
}));
jest.mock('@oxy.so/core', () => ({
  authenticatedApiCall: (_service: unknown, _session: unknown, run: () => unknown) => run(),
}));
jest.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data:
      queryKey.at(-1) === 'withdrawals'
        ? [{ sourceId: mockSource.sourceId, requestedAt: null }]
        : [mockSource],
  }),
}));
jest.mock('@/lib/payments/plusBilling', () => ({
  withdrawPlus: (...args: unknown[]) => mockWithdraw(...args),
}));
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `SettingsSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ SettingsSkeleton: () => null }))() as Record<string, unknown>;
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
  return { ...mod, SettingsSkeleton: asView(mod.SettingsSkeleton) };
});
jest.mock('@oxy.so/bloom/grouped-section', () => require('@/test-support/bloomGroupedSection'));
jest.mock('@oxy.so/bloom/typography', () => ({
  ...jest.requireActual('@oxy.so/bloom/typography'),
  Text: 'span',
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: (props: object) => <button {...props} /> }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'action-id' }));
// The page reaches billing through the Plus checkout runtime, which also carries
// the checkout's key storage; this page never uses it.
jest.mock('@/lib/payments/plusCheckoutStorage', () => ({}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

let tree: TestRenderer.ReactTestRenderer;
beforeEach(async () => {
  jest.clearAllMocks();
  await act(async () => {
    tree = TestRenderer.create(toElement(PlusSettingsPage()));
  });
});
afterEach(() => act(() => tree.unmount()));

function action(label: string) {
  return tree.root.findAllByType(Button).find(({ props }) => props.children === label);
}

it('schedules cancellation in one click and confirms the period end', async () => {
  await act(async () => action('plus.settings.cancel')?.props.onPress());
  expect(mockCancel).toHaveBeenCalledWith('standalone-1', 'payer', 'action-id');
  expect(action('plus.settings.cancel')).toBeUndefined();
  expect(JSON.stringify(tree.toJSON())).toContain('plus.settings.canceled');
});

it('submits withdrawal only after the separate confirmation', async () => {
  await act(async () => action('plus.settings.withdraw')?.props.onPress());
  expect(mockWithdraw).not.toHaveBeenCalled();
  await act(async () => action('plus.settings.confirmWithdrawal')?.props.onPress());
  expect(mockWithdraw).toHaveBeenCalledWith('payer', 'standalone-1');
  expect(JSON.stringify(tree.toJSON())).toContain('plus.settings.withdrawalReceived');
  expect(action('plus.settings.cancel')).toBeUndefined();
});
