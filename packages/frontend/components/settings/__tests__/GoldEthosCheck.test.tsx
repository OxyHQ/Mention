import { QueryClientProvider } from '@tanstack/react-query';
import type { SettingsPageSection } from '@oxy.so/bloom/settings-modal';
import { Switch } from '@oxy.so/bloom/switch';
import { TrustBadge } from '@oxy.so/bloom/trust-badge';
import TestRenderer, { act } from 'react-test-renderer';
import { AccountTrustBadge } from '@/components/Trust/AccountTrustBadge';
import { queryClient } from '@/lib/queryClient';
import { publicQueryKeys, viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { useAppearanceStore, type UserAppearance } from '@/stores/appearanceStore';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { waitUntil } from '@/test-support/waitUntil';
import Appearance from '../pages/appearance';

const mockBadge = jest.fn();
const mockAccess = jest.fn();
const mockPlans = jest.fn();
const mockPut = jest.fn();
const mockError = jest.fn();
let mockViewer = 'viewer-a';
let mockSession = 'session-a';
let mockEpoch = 1;
let mockScore: unknown = 100;
let mockSignedIn = true;
let mockRows: SettingsPageSection[];

jest.mock('@/lib/queryClient', () => {
  const { QueryClient } = jest.requireActual('@tanstack/react-query');
  return {
    queryClient: new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    }),
  };
});
jest.mock('@/config', () => ({
  MENTION_PLUS_PRODUCT_ID: 'product',
  MENTION_PLUS_CAPABILITY_KEY: 'plus',
}));
jest.mock('@/utils/api', () => ({
  publicApi: { get: (...args: unknown[]) => mockBadge(...args) },
  api: { put: (...args: unknown[]) => mockPut(...args) },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: mockViewer, trustScore: mockScore, verified: true },
    canUsePrivateApi: mockSignedIn,
    oxyServices: {
      http: { getSessionEpoch: () => mockEpoch },
      billing: { productAccess: mockAccess, productPlans: mockPlans },
    },
  }),
  useOxy: () => ({ activeSessionId: mockSession }),
  useAccountThemeControls: () => ({ source: 'app' }),
}));
jest.mock('@/components/Trust/TrustInfoDialog', () => ({ showTrustInfo: jest.fn() }));
jest.mock('@/stores/railWidgets', () => ({ useFaircoinWidget: () => false }));
jest.mock('@oxy.so/bloom/trust-badge', () => ({ TrustBadge: () => null }));
jest.mock('@oxy.so/bloom/toast', () => ({
  toast: { error: (message: string) => mockError(message) },
}));
jest.mock('@oxy.so/bloom/theme', () => ({ useBloomTheme: () => ({ mode: 'system' }) }));
jest.mock('@oxy.so/bloom/settings-modal/select', () => ({ SettingsSelect: () => null }));
jest.mock('@oxy.so/bloom/settings-modal', () => ({
  SettingsGeneralPage: ({ sections }: { sections: SettingsPageSection[] }) => {
    mockRows = sections;
    return sections.find((part) => part.key === 'ethos')?.rows[0].control ?? null;
  },
}));
jest.mock('@oxy.so/bloom/switch', () => ({ Switch: () => null }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const settings = (gold?: boolean, id = mockViewer): UserAppearance => ({
  oxyUserId: id,
  appearance: { themeMode: 'light', postTextExpand: 'more', goldEthosCheck: gold },
});
const badge = (enabled: boolean, gold: boolean) => ({ data: { data: { enabled, gold } } });
const entitlement = (id = mockViewer, grants = ['grant']) => ({
  subjectAccountId: id,
  productId: 'product',
  capabilities: [{ key: 'plus', grantIds: grants }],
});
const ownBadge = publicQueryKeys.ethosCheck('viewer-a');
const otherBadge = publicQueryKeys.ethosCheck('viewer-b');
const accessKey = viewerQueryKeys.mentionPlusAccess('viewer-a', 'session-a', 'product', 'plus');
let renderer: TestRenderer.ReactTestRenderer | undefined;
function render(showSeal = false) {
  const page = (
    <QueryClientProvider client={queryClient}>
      <Appearance />
      {showSeal && <AccountTrustBadge accountId={mockViewer} score={100} />}
    </QueryClientProvider>
  );
  act(() => {
    if (renderer) renderer.update(page);
    else renderer = TestRenderer.create(page);
  });
}
const view = () => {
  if (!renderer) throw new Error('Expected a mounted appearance page');
  return renderer.root;
};
const control = () => view().findByType(Switch).props;
const seal = () => view().findByType(TrustBadge).props;
const row = () => mockRows.find((part) => part.key === 'ethos')?.rows[0];
const ready = () =>
  waitUntil(() => view().findAllByType(Switch).length === 1, 'owner gold check preference');

beforeEach(() => {
  jest.resetAllMocks();
  mockViewer = 'viewer-a';
  mockSession = 'session-a';
  mockEpoch = 1;
  mockSignedIn = true;
  mockScore = 100;
  signInAs(mockViewer);
  mockBadge.mockResolvedValue(badge(true, true));
  mockAccess.mockResolvedValue(entitlement());
  useAppearanceStore.setState({ mySettings: settings(), loading: false, error: null });
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  useAppearanceStore.getState().resetViewerState();
  queryClient.clear();
  signOutForTests();
  expect(mockPlans).not.toHaveBeenCalled();
});

it.each(['guest', 'no session', 'other owner', 'no settings', '99', 'string', 'missing'])(
  'does not read the badge or billing for %s, even when verified',
  (reason) => {
    if (reason === 'guest') mockSignedIn = false;
    if (reason === 'no session') mockSession = '';
    if (reason === 'other owner')
      useAppearanceStore.setState({ mySettings: settings(false, 'viewer-b') });
    if (reason === 'no settings') useAppearanceStore.setState({ mySettings: null });
    if (reason === '99') mockScore = 99;
    if (reason === 'string') mockScore = '100';
    if (reason === 'missing') mockScore = undefined;
    render();
    expect(row()).toBeUndefined();
    expect(mockBadge).not.toHaveBeenCalled();
    expect(mockAccess).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
  },
);

it.each(['disabled', 'failed'])(
  'does not check Plus when the server flag is %s',
  async (reason) => {
    if (reason === 'failed') mockBadge.mockRejectedValueOnce(new Error('offline'));
    else mockBadge.mockResolvedValueOnce(badge(false, false));
    render();
    await waitUntil(
      () => queryClient.getQueryState(ownBadge)?.fetchStatus === 'idle',
      'public gate',
    );
    expect(row()).toBeUndefined();
    expect(mockAccess).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
  },
);

it.each(['no grant', 'wrong account', 'failed'])(
  'keeps a cached gold badge from granting access with %s',
  async (reason) => {
    if (reason === 'failed') mockAccess.mockRejectedValueOnce(new Error('offline'));
    else
      mockAccess.mockResolvedValueOnce(
        reason === 'wrong account' ? entitlement('viewer-b') : entitlement(mockViewer, []),
      );
    render();
    await waitUntil(
      () => queryClient.getQueryState(accessKey)?.fetchStatus === 'idle',
      'access result',
    );
    expect(row()).toBeUndefined();
    expect(mockPut).not.toHaveBeenCalled();
  },
);

it('defaults on, updates only the private flag, rolls the public colour forward only on confirmation', async () => {
  const publicDesign = viewerQueryKeys.appearanceForUser('viewer-b', 'viewer-a');
  const initial = { oxyUserId: 'viewer-a', profileLayout: 'standard' };
  queryClient.setQueryData(publicDesign, initial);
  queryClient.setQueryData(otherBadge, { enabled: true, gold: true });
  render(true);
  await ready();
  expect(control()).toMatchObject({
    checked: true,
    disabled: false,
    accessibilityLabel: 'settings.appearance.goldEthosCheck.title',
  });
  expect(row()?.description).toBe('settings.appearance.goldEthosCheck.description');
  expect(mockBadge).toHaveBeenCalledTimes(1);
  expect(seal().variant).toBe('gold');
  const pending = Promise.withResolvers<{ data: UserAppearance }>();
  mockPut.mockReturnValueOnce(pending.promise);
  const change = control().onCheckedChange;
  let saved: Promise<void>;
  act(() => {
    saved = change(false);
    void change(false);
  });
  expect(control()).toMatchObject({ checked: false, disabled: true });
  expect(mockPut).toHaveBeenCalledTimes(1);
  expect(mockPut).toHaveBeenCalledWith('profile/settings', {
    appearance: { goldEthosCheck: false },
  });
  expect(queryClient.getQueryData(publicDesign)).toEqual(initial);
  expect(seal().variant).toBe('gold');
  mockBadge.mockResolvedValue(badge(true, false));
  await act(async () => {
    pending.resolve({ data: settings(false) });
    await saved;
  });
  await waitUntil(() => seal().variant === 'standard', 'fresh non-gold Ethos badge');
  expect(mockBadge).toHaveBeenCalledTimes(2);
  expect(mockBadge).toHaveBeenLastCalledWith('/profile/badge/viewer-a');
  expect(queryClient.getQueryData(viewerQueryKeys.settings(mockViewer))).toEqual(settings(false));
  expect(queryClient.getQueryData(publicDesign)).toEqual(initial);
  expect(queryClient.getQueryState(otherBadge)?.isInvalidated).toBe(false);
  expect(control()).toMatchObject({ checked: false, disabled: false });
});

it('can opt back in after opting out, without forcing an unconfirmed gold colour', async () => {
  useAppearanceStore.setState({ mySettings: settings(false) });
  mockBadge.mockResolvedValue(badge(true, false));
  mockPut.mockResolvedValueOnce({ data: settings(true) });
  render(true);
  await ready();
  expect(control().checked).toBe(false);
  await act(async () => {
    await control().onCheckedChange(true);
  });
  expect(mockPut).toHaveBeenCalledWith('profile/settings', {
    appearance: { goldEthosCheck: true },
  });
  expect(control().checked).toBe(true);
  expect(seal().variant).toBe('standard');
  expect(mockBadge).toHaveBeenCalledTimes(2);
});

it.each(['failure', 'different owner', 'unconfirmed'])(
  'restores the old state after a %s response',
  async (reason) => {
    if (reason === 'failure') mockPut.mockRejectedValueOnce(new Error('private details'));
    else
      mockPut.mockResolvedValueOnce({
        data: reason === 'different owner' ? settings(false, 'viewer-b') : settings(true),
      });
    render();
    await ready();
    await act(async () => {
      await control().onCheckedChange(false);
    });
    expect(control()).toMatchObject({ checked: true, disabled: false });
    expect(useAppearanceStore.getState().mySettings).toEqual(settings());
    expect(queryClient.getQueryData(viewerQueryKeys.settings('viewer-b'))).toBeUndefined();
    expect(mockBadge).toHaveBeenCalledTimes(1);
    expect(mockError).toHaveBeenCalledWith('settings.saveFailed');
  },
);

it('rejects late writes and acknowledgements across a session change', async () => {
  render();
  await ready();
  const change = control().onCheckedChange;
  const pending = Promise.withResolvers<{ data: UserAppearance }>();
  mockPut.mockReturnValueOnce(pending.promise);
  let saved: Promise<void>;
  act(() => {
    saved = change(false);
  });
  mockViewer = 'viewer-b';
  mockSession = 'session-b';
  mockEpoch++;
  signInAs(mockViewer);
  act(() => {
    useAppearanceStore.getState().resetViewerState();
    useAppearanceStore.setState({ mySettings: settings(true) });
  });
  mockAccess.mockResolvedValueOnce(entitlement(mockViewer, []));
  render();
  await act(async () => {
    await change(false);
    pending.resolve({ data: settings(false, 'viewer-a') });
    await saved;
  });
  expect(mockPut).toHaveBeenCalledTimes(1);
  expect(row()).toBeUndefined();
  expect(mockError).not.toHaveBeenCalled();
  expect(queryClient.getQueryData(viewerQueryKeys.settings('viewer-a'))).toBeUndefined();
  expect(useAppearanceStore.getState().mySettings).toEqual(settings(true));
});
