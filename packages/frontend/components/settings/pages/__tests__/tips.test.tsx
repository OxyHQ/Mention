import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TipSettings } from '@mention/shared-types/tips';
import { catalogText } from '@/test-support/catalog';
import TipsSettingsPage from '../tips';

/**
 * Settings → Tips: one switch (on by default), the wallet's state, and what you received. Nothing to link.
 */

const mockService = {
  settings: jest.fn(),
  setAcceptTips: jest.fn(),
};
const mockShowBottomSheet = jest.fn();
const mockToast = jest.fn();
let mockCanUsePrivateApi = true;
jest.mock('@/services/tipService', () => ({
  tipService: {
    settings: (...args: unknown[]) => mockService.settings(...args),
    setAcceptTips: (...args: unknown[]) => mockService.setAcceptTips(...args),
  },
}));
jest.mock('react-i18next', () => require('@/test-support/catalog').catalogTranslationMock());
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'viewer-1' },
    canUsePrivateApi: mockCanUsePrivateApi,
    isPrivateApiPending: false,
    showBottomSheet: (...args: unknown[]) => mockShowBottomSheet(...args),
  }),
  OxyAuthPrompt: 'OxyAuthPrompt',
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({ SettingsSkeleton: 'SettingsSkeleton' }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/admonition', () => {
  const { Text: NativeText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Admonition: ({ children }: { children: string }) => <NativeText>{children}</NativeText>,
  };
});
jest.mock('@oxy.so/bloom/settings-modal', () => ({
  SettingsSection: require('react-native').View,
}));
jest.mock('@oxy.so/bloom/grouped-section', () => require('@/test-support/bloomGroupedSection'));
jest.mock('@oxy.so/bloom/switch', () => ({ Switch: 'Switch' }));

const ready: TipSettings = {
  acceptTips: true,
  wallet: 'ready',
  received: {
    count: 2,
    fairBaseUnits: 750_000_000,
    recent: [
      {
        id: 'tip-2',
        amountFairBaseUnits: 250_000_000,
        postId: null,
        settledAt: '2027-01-02T10:00:00.000Z',
        tipper: { id: 'u2', username: 'grace', displayName: 'Grace' },
      },
      {
        id: 'tip-1',
        amountFairBaseUnits: 500_000_000,
        postId: 'post-1',
        settledAt: '2027-01-01T10:00:00.000Z',
        tipper: null,
      },
    ],
  },
};
const missing: TipSettings = {
  acceptTips: true,
  wallet: 'missing',
  received: { count: 0, fairBaseUnits: 0, recent: [] },
};

let renderer: TestRenderer.ReactTestRenderer;
async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>
        <TipsSettingsPage />
      </QueryClientProvider>,
    );
  });
  await settle();
}
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const buttons = () => renderer.root.findAll((node) => (node.type as unknown) === 'Button');
const button = (label: string) => {
  const found = buttons().find((node) => [node.props.children].flat().join('') === label);
  if (!found) throw new Error(`no "${label}" among ${buttons().map((b) => b.props.children)}`);
  return found;
};
const hasButton = (label: string) =>
  buttons().some((node) => [node.props.children].flat().join('') === label);
const texts = () =>
  renderer.root.findAllByType(Text).map((node) => [node.props.children].flat().join(''));

beforeEach(() => {
  jest.clearAllMocks();
  mockCanUsePrivateApi = true;
});
afterEach(() => act(() => renderer.unmount()));

describe('Settings → Tips', () => {
  it('asks a signed-out visitor to sign in', async () => {
    mockCanUsePrivateApi = false;
    await render();
    expect(renderer.root.findAll((n) => (n.type as unknown) === 'OxyAuthPrompt')).toHaveLength(1);
    expect(mockService.settings).not.toHaveBeenCalled();
  });

  it('is one switch, on by default, with the wallet ready and nothing to link', async () => {
    mockService.settings.mockResolvedValue(ready);
    await render();
    const toggle = renderer.root.findByType('Switch' as never);
    expect(toggle.props.checked).toBe(true);
    expect(texts()).toEqual(
      expect.arrayContaining([
        catalogText('tips.settings.accept'),
        catalogText('tips.settings.wallet.ready'),
        catalogText('tips.settings.direct'),
        catalogText('tips.settings.risk'),
      ]),
    );
    // No linking, confirming, or wallet prompt for a creator who already has a wallet.
    expect(buttons()).toHaveLength(0);
    expect(mockShowBottomSheet).not.toHaveBeenCalled();
  });

  it('lets a creator switch tips off and on, and shows what they received', async () => {
    mockService.settings.mockResolvedValue(ready);
    mockService.setAcceptTips.mockResolvedValue({ ...ready, acceptTips: false });
    await render();
    const toggle = () => renderer.root.findByType('Switch' as never);
    await act(async () => toggle().props.onCheckedChange(false));
    await settle();
    expect(mockService.setAcceptTips).toHaveBeenCalledWith(false);
    expect(toggle().props.checked).toBe(false);

    expect(texts()).toEqual(
      expect.arrayContaining([
        catalogText('tips.settings.receivedTotal', { amount: '7.5' }),
        catalogText('tips.settings.receivedCount', { count: 2 }),
        catalogText('tips.settings.receivedRow', { amount: '2.5' }),
        catalogText('tips.settings.receivedRow', { amount: '5' }),
      ]),
    );
    expect(texts().some((t) => t.startsWith('From Grace'))).toBe(true);
    expect(texts().some((t) => t.startsWith('From Someone'))).toBe(true);
  });

  it('a creator with no wallet yet is told what creating one does, and can switch tips off all the same', async () => {
    mockService.settings.mockResolvedValue(missing);
    mockService.setAcceptTips.mockResolvedValue({ ...missing, acceptTips: false });
    await render();
    expect(texts()).toEqual(
      expect.arrayContaining([
        catalogText('tips.settings.wallet.missing'),
        catalogText('tips.settings.createWalletWhat'),
      ]),
    );
    // Nothing to list until there is a wallet.
    expect(texts()).not.toContain(catalogText('tips.settings.receivedSection'));
    await act(async () => renderer.root.findByType('Switch' as never).props.onCheckedChange(false));
    await settle();
    expect(mockService.setAcceptTips).toHaveBeenCalledWith(false);
  });

  it('opens Oxy’s own Commons link sheet from the creator’s one tap, and checks again on demand', async () => {
    mockService.settings.mockResolvedValue(missing);
    await render();
    await act(async () => {
      button(catalogText('tips.settings.createWallet')).props.onPress();
    });
    expect(mockShowBottomSheet).toHaveBeenCalledWith({ screen: 'LinkCommons' });

    mockService.settings.mockResolvedValue(ready);
    await act(async () => {
      button(catalogText('tips.settings.refresh')).props.onPress();
    });
    await settle();
    expect(hasButton(catalogText('tips.settings.createWallet'))).toBe(false);
    expect(texts()).toContain(catalogText('tips.settings.wallet.ready'));
  });

  it('does not ask for a wallet when Oxy could not be asked about it', async () => {
    mockService.settings.mockResolvedValue({ ...ready, wallet: 'unknown' });
    await render();
    expect(texts()).toContain(catalogText('tips.settings.wallet.unknown'));
    expect(hasButton(catalogText('tips.settings.createWallet'))).toBe(false);
  });

  it('says so when a setting could not be saved', async () => {
    mockService.settings.mockResolvedValue(ready);
    mockService.setAcceptTips.mockRejectedValue({
      isAxiosError: true,
      response: { status: 503, data: { code: 'tips-unavailable' } },
    });
    await render();
    await act(async () => renderer.root.findByType('Switch' as never).props.onCheckedChange(false));
    await settle();
    expect(mockToast).toHaveBeenCalledWith(catalogText('tips.errors.unavailable'), {
      type: 'error',
    });
  });

  it('offers a retry when the settings cannot be read', async () => {
    mockService.settings.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(ready);
    await render();
    expect(texts()).toContain(catalogText('tips.errors.generic'));
    await act(async () => {
      button(catalogText('common.retry')).props.onPress();
    });
    await settle();
    expect(renderer.root.findAllByType('Switch' as never)).toHaveLength(1);
  });
});
