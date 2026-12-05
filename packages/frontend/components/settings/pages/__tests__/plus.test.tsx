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
jest.mock('@/components/loading/ContentSkeleton', () => ({ SettingsSkeleton: () => null }));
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
