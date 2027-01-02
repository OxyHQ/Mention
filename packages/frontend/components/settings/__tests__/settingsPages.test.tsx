import { act, create } from 'react-test-renderer';
import type { MentionSettingsPages } from '../settingsPages';
import { SETTINGS_PAGE_IDS } from '../settingsRoutes';

const mockNavigate = jest.fn();
const mockAuth = { isAuthResolved: true, isAuthenticated: true };
jest.mock('@/context/MentionSettingsContext', () => ({
  useMentionSettings: () => ({ navigate: mockNavigate }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// Exercise the real navigation manifest without mounting page clients.
for (const id of SETTINGS_PAGE_IDS) jest.doMock(`../pages/${id}`, () => () => null);
const { useMentionSettingsPages } =
  jest.requireActual<typeof import('../settingsPages')>('../settingsPages');

function settings(authenticated: boolean, resolved = true): MentionSettingsPages {
  mockAuth.isAuthResolved = resolved;
  mockAuth.isAuthenticated = authenticated;
  let current: MentionSettingsPages | undefined;
  function Read() {
    current = useMentionSettingsPages();
    return null;
  }
  let tree: ReturnType<typeof create>;
  act(() => {
    tree = create(<Read />);
  });
  act(() => tree.unmount());
  if (!current) throw new Error('Missing settings');
  return current;
}

it('starts at Account and lists the shop after the profile editor', () => {
  const { groups } = settings(true);
  expect(groups[0]?.items.slice(0, 3).map((item) => item.page)).toEqual([
    'account',
    'edit-profile',
    'commerce',
  ]);
});

it('uses the existing Plus route as an action before About for signed-in accounts', () => {
  const { groups } = settings(true);
  const rows = groups.find((group) => group.key === 'preferences')?.items ?? [];
  expect(rows.slice(-3).map((item) => item.key)).toEqual(['language', 'plus', 'about']);
  const plus = rows.find((item) => item.key === 'plus');
  expect(plus?.page).toBeUndefined();
  expect(plus?.label).toBe('sidebar.accountMenu.plus');
  plus?.onPress?.();
  expect(mockNavigate.mock.calls).toEqual([['/plus']]);
});

it.each([
  [false, true],
  [false, false],
  [true, false],
])(
  'keeps the account action hidden with authenticated=%s and resolved=%s',
  (authenticated, resolved) => {
    const { groups } = settings(authenticated, resolved);
    expect(groups.some((group) => group.items.some((item) => item.key === 'plus'))).toBe(false);
  },
);

it('keeps photo upload quality beside media preferences without requiring a subscription', () => {
  const { groups } = settings(false);
  const pages =
    groups.find((group) => group.key === 'preferences')?.items.map((row) => row.page) ?? [];
  const start = pages.indexOf('external-media');
  expect(pages.slice(start, start + 3)).toEqual([
    'external-media',
    'upload-quality',
    'thread-preferences',
  ]);
});
