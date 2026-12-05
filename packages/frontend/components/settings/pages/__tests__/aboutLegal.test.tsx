import { GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
// The language draws Bloom's section from its rows module.
import { SettingsSection } from '@oxy.so/bloom/settings-modal/rows';
import { act, create } from 'react-test-renderer';
import { openExternalLink } from '@/utils/openExternalLink';
import { toElement } from '@oxy.so/bloom-language/core';
import { AboutScreen } from '../about.bloom';

jest.mock('react-i18next', () => require('@/test-support/catalog').catalogTranslationMock());
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { primary: 'blue' } }),
}));
jest.mock('@oxy.so/bloom/grouped-section', () => require('@/test-support/bloomGroupedSection'));
jest.mock('@oxy.so/bloom/settings-modal', () => ({
  SettingsSection: require('react-native').View,
  SettingsValueField: require('react-native').Text,
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => ({}) }));
jest.mock('@/assets/logo', () => ({ LogoIcon: () => null }));
jest.mock('@/context/MentionSettingsContext', () => ({
  useMentionSettings: () => ({ afterClose: jest.fn() }),
  useSettingsRouter: () => ({ push: jest.fn() }),
}));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn(), alertDialog: jest.fn() }));
jest.mock('@/utils/openExternalLink', () => ({ openExternalLink: jest.fn() }));

it('opens both Mention legal pages from the About section', () => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(toElement(AboutScreen()));
  });
  const section = tree.root
    .findAllByType(SettingsSection)
    .find((node) => node.props.label === 'Legal');
  const rows = section?.findAllByType(GroupedSectionItem);
  expect(rows?.map((row) => row.props.title)).toEqual(['Terms of Service', 'Privacy Policy']);
  for (const row of rows ?? []) act(() => row.props.onPress());
  expect(jest.mocked(openExternalLink).mock.calls).toEqual([
    ['https://oxy.so/transparency/legal/terms/#section-24'],
    ['https://oxy.so/transparency/legal/privacy/#section-11'],
  ]);
  act(() => tree.unmount());
});
