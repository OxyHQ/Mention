import type { SettingsPageSection } from '@oxy.so/bloom/settings-modal';
import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import EditProfileSettingsPage from '../pages/edit-profile';

const mockSave = jest.fn();
const mockToast = jest.fn();
const mockUser = { id: 'reader', kind: 'personal' };
let mockSections: SettingsPageSection[];
const mockStore = {
  loading: false,
  mySettings: { oxyUserId: 'reader', profileLayout: undefined as string | undefined },
  updateMySettings: mockSave,
};

jest.mock('@/stores/appearanceStore', () => ({
  useAppearanceStore: Object.assign(
    (selector: (state: unknown) => unknown) => selector(mockStore),
    { getState: () => mockStore },
  ),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ canUsePrivateApi: true, user: mockUser }),
  useAccountColorSave: () => ({ colors: [] }),
}));
jest.mock('@oxy.so/bloom/theme', () => ({ COLOR_PRESET_REGISTRY: [] }));
jest.mock('@oxy.so/bloom/settings-modal', () => ({
  SettingsGeneralPage: ({ sections }: { sections: SettingsPageSection[] }) => {
    mockSections = sections;
    return null;
  },
}));
jest.mock('@oxy.so/bloom/toast', () => ({
  toast: { error: (...args: unknown[]) => mockToast(...args) },
}));
jest.mock('@oxy.so/bloom/settings-modal/select', () => ({ SettingsSelect: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ SettingsSkeleton: () => null }));
jest.mock('@/components/settings/useOxyIdentityRows', () => ({ useOxyIdentityRows: () => [] }));
jest.mock('@/components/Profile/EditProfile/BannerSection', () => ({ BannerSection: () => null }));
jest.mock('@/components/Profile/EditProfile/PinnedMediaSection', () => ({
  PinnedMediaSection: () => null,
}));
jest.mock('@/hooks/useAccountTheme', () => ({ markPresetSelection: jest.fn() }));
jest.mock('@/hooks/useMentionColorViewer', () => ({ useMentionColorViewer: () => null }));
jest.mock('@/lib/colorEntitlement', () => ({ isColorEntitled: () => true }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let renderer: TestRenderer.ReactTestRenderer;
beforeEach(() => {
  mockSave.mockReset().mockResolvedValue({ oxyUserId: 'reader' });
  mockToast.mockClear();
  mockUser.kind = 'personal';
  mockStore.loading = false;
  mockStore.mySettings = { oxyUserId: 'reader', profileLayout: undefined };
});
afterEach(() => act(() => renderer?.unmount()));

function renderChoice() {
  act(() => {
    renderer = TestRenderer.create(<EditProfileSettingsPage />);
  });
  const row = mockSections
    .find(({ key }) => key === 'look')
    ?.rows.find(({ key }) => key === 'layout');
  if (!row) throw new Error('Missing profile layout picker');
  const control = row.control as React.ReactElement<{ onChange: (value: string) => Promise<void> }>;
  return { ...control.props, description: row.description };
}

it.each([
  ['personal', undefined, 'standard', 'Standard'],
  ['channel', undefined, 'publication', 'Publication'],
  ['channel', 'standard', 'standard', 'Standard'],
  ['organization', 'publication', 'publication', 'Publication'],
])('displays the effective choice on a %s profile with %s', (kind, stored, value, label) => {
  mockUser.kind = String(kind);
  mockStore.mySettings.profileLayout = stored;
  expect(renderChoice()).toMatchObject({
    value,
    disabled: false,
    description: `settings.editProfile.layout${label}Description`,
    items: [
      { value: 'standard', label: 'settings.editProfile.layoutStandard' },
      { value: 'publication', label: 'settings.editProfile.layoutPublication' },
    ],
  });
  expect(mockSave).not.toHaveBeenCalled();
});

it('only saves a different, recognized choice', async () => {
  const { onChange } = renderChoice();
  await onChange('standard');
  await onChange('invalid');
  await onChange('publication');
  expect(mockSave.mock.calls).toEqual([[{ profileLayout: 'publication' }]]);
  expect(mockToast).not.toHaveBeenCalled();
});

it('disables the control during a save, and rechecks the viewer when choosing', async () => {
  mockStore.loading = true;
  const choice = renderChoice();
  expect(choice).toMatchObject({ disabled: true });
  await choice.onChange('publication');
  mockStore.loading = false;
  mockStore.mySettings.oxyUserId = 'other';
  await choice.onChange('publication');
  expect(mockSave).not.toHaveBeenCalled();
});

it('reports a rejected save to the same reader only', async () => {
  mockSave.mockResolvedValueOnce(null);
  const { onChange } = renderChoice();
  await onChange('publication');
  expect(mockToast).toHaveBeenCalledWith('settings.saveFailed');
  mockSave.mockImplementationOnce(async () => {
    mockStore.mySettings.oxyUserId = 'other';
    return null;
  });
  await onChange('publication');
  expect(mockToast).toHaveBeenCalledTimes(1);
});
