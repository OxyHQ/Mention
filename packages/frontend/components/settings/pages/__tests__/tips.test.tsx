import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TipSettings } from '@mention/shared-types/tips';
import { catalogText } from '@/test-support/catalog';
import TipsSettingsPage from '../tips';

/**
 * Settings → Tips: link your own Peable wallet, switch tips on or off, and see what you received.
 */

const mockService = {
  settings: jest.fn(),
  link: jest.fn(),
  sync: jest.fn(),
  setEnabled: jest.fn(),
};
const mockOpenBrowser = jest.fn(async () => undefined);
const mockToast = jest.fn();
let mockCanUsePrivateApi = true;
jest.mock('@/services/tipService', () => ({
  tipService: {
    settings: (...args: unknown[]) => mockService.settings(...args),
    link: (...args: unknown[]) => mockService.link(...args),
    sync: (...args: unknown[]) => mockService.sync(...args),
    setEnabled: (...args: unknown[]) => mockService.setEnabled(...args),
  },
}));
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: (...args: unknown[]) =>
    (mockOpenBrowser as (...a: unknown[]) => unknown)(...args),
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

const base: TipSettings = {
  status: 'not_linked',
  enabled: false,
  receiving: false,
  network: null,
  confirmedAt: null,
  received: { count: 0, fairBaseUnits: 0, recent: [] },
};
const active: TipSettings = {
  ...base,
  status: 'active',
  enabled: true,
  receiving: true,
  network: 'testnet',
  confirmedAt: '2027-01-02T00:00:00.000Z',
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

  it('starts with a link action, the non-custodial explanation and the plain risk note', async () => {
    mockService.settings.mockResolvedValue(base);
    await render();
    expect(hasButton(catalogText('tips.settings.link'))).toBe(true);
    expect(texts()).toEqual(
      expect.arrayContaining([
        catalogText('tips.settings.direct'),
        catalogText('tips.settings.risk'),
        catalogText('tips.settings.status.not_linked'),
      ]),
    );
    // Nothing to switch or list until the wallet is confirmed.
    expect(renderer.root.findAll((n) => (n.type as unknown) === 'Switch')).toHaveLength(0);
    expect(texts()).not.toContain(catalogText('tips.settings.receivedSection'));
    expect(mockService.sync).not.toHaveBeenCalled();
  });

  it('opens Peable’s page to link, then reads what the creator confirmed', async () => {
    mockService.settings.mockResolvedValue(base);
    mockService.link.mockResolvedValue({
      url: 'https://checkout.peable.test/connect/abc',
      expiresAt: '2027-01-02T01:00:00.000Z',
    });
    mockService.sync.mockResolvedValue(active);
    await render();
    await act(async () => {
      button(catalogText('tips.settings.link')).props.onPress();
    });
    await settle();
    expect(mockService.link).toHaveBeenCalledTimes(1);
    expect(mockOpenBrowser).toHaveBeenCalledWith('https://checkout.peable.test/connect/abc');
    expect(mockService.sync).toHaveBeenCalledTimes(1);
    expect(texts()).toContain(catalogText('tips.settings.status.active'));
    expect(hasButton(catalogText('tips.settings.link'))).toBe(false);
  });

  it('reads Peable once when a creator comes back still pending, and offers to continue', async () => {
    mockService.settings.mockResolvedValue({ ...base, status: 'pending', enabled: true });
    mockService.sync.mockResolvedValue({ ...base, status: 'pending', enabled: true });
    await render();
    await settle();
    expect(mockService.sync).toHaveBeenCalledTimes(1);
    expect(hasButton(catalogText('tips.settings.continueLinking'))).toBe(true);
    expect(texts()).toContain(catalogText('tips.settings.status.pending'));
  });

  it('lets an active creator switch tips off and on, and shows what they received', async () => {
    mockService.settings.mockResolvedValue(active);
    mockService.setEnabled.mockResolvedValue({ ...active, enabled: false, receiving: false });
    await render();
    const toggle = () => renderer.root.findByType('Switch' as never);
    expect(toggle().props.checked).toBe(true);
    await act(async () => toggle().props.onCheckedChange(false));
    await settle();
    expect(mockService.setEnabled).toHaveBeenCalledWith(false);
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

  it('checks the status on demand', async () => {
    mockService.settings.mockResolvedValue(active);
    mockService.sync.mockResolvedValue(active);
    await render();
    await act(async () => {
      button(catalogText('tips.settings.refresh')).props.onPress();
    });
    await settle();
    expect(mockService.sync).toHaveBeenCalledTimes(1);
  });

  it('says so when a setting could not be saved', async () => {
    mockService.settings.mockResolvedValue(active);
    mockService.setEnabled.mockRejectedValue({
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
    mockService.settings.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(base);
    await render();
    expect(texts()).toContain(catalogText('tips.errors.generic'));
    await act(async () => {
      button(catalogText('common.retry')).props.onPress();
    });
    await settle();
    expect(hasButton(catalogText('tips.settings.link'))).toBe(true);
  });
});
