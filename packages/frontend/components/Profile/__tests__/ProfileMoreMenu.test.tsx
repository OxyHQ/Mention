import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import type { ProfileData } from '@/hooks/useProfileData';
import { ProfileMoreMenu, type ProfileMoreMenuProps } from '../ProfileMoreMenu';

/**
 * Which rows the profile "…" menu offers, and whether it exists at all.
 *
 * Signed out, every shared row (lists, starter packs, mute, block, report) is a
 * write on the viewer's own account and could only answer 401 (#1126), so none
 * is offered — and with nothing left, the menu renders nothing so neither
 * profile screen renders a "…" that opens an empty menu.
 */

let mockAuth = {
  canUsePrivateApi: true,
  oxyServices: { blockUser: jest.fn() },
  user: { id: 'reader' },
};
const mockPush = jest.fn();
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));

jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: { error: '#f00' } }) }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
// The sheets the rows open are never rendered here; stubbing them keeps their
// service graphs out of the test.
jest.mock('@/utils/sheet', () => ({ presentSheet: jest.fn() }));
jest.mock('@/components/report/ReportModal', () => ({ ReportModal: () => null }));
jest.mock('@/components/Lists/AddToListSheet', () => ({ AddToListSheet: () => null }));
jest.mock('@/components/AddToStarterPackSheet', () => ({ AddToStarterPackSheet: () => null }));
jest.mock('@/services/muteService', () => ({ muteService: { muteUser: jest.fn() } }));
jest.mock('@/services/privacyService', () => ({ refreshPrivacyLists: jest.fn() }));
jest.mock('@/services/reportService', () => ({ reportService: { reportUser: jest.fn() } }));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));

const profileData = { id: 'u1', username: 'ana' } as ProfileData;
const mockToggle = jest.fn();
const mockPoke = jest.fn();
jest.mock('../hooks/usePoke', () => ({ usePoke: (...args: unknown[]) => mockPoke(...args) }));

/** The labels of the menu's rows, or `null` when the component renders nothing. */
async function render(
  props: Omit<ProfileMoreMenuProps, 'profileData' | 'children'>,
  account: ProfileData = profileData,
) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <ProfileMoreMenu profileData={account} {...props}>
        <Text>more</Text>
      </ProfileMoreMenu>,
    );
  });
  if (renderer.toJSON() === null) return null;
  return renderer.root
    .findAll((node) => node.type === Text && node.props.accessibilityRole === 'menuitem')
    .map((node) => String(node.props.children));
}

beforeEach(() => {
  mockPoke.mockReset().mockReturnValue({ poked: false, loading: false, toggle: mockToggle });
  mockAuth = {
    canUsePrivateApi: true,
    oxyServices: { blockUser: jest.fn() },
    user: { id: 'reader' },
  };
});

describe('ProfileMoreMenu', () => {
  it('limits the archive to the signed-in owner, even with an open menu during account switch', async () => {
    signInAs('u1');
    mockAuth.user.id = 'u1';
    let root!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        root = TestRenderer.create(
          <ProfileMoreMenu profileData={profileData} viewerOperatesAccount>
            <Text>more</Text>
          </ProfileMoreMenu>,
        );
      });
      const rows = root.root.findAll(
        (node) => node.type === Text && node.props.accessibilityRole === 'menuitem',
      );
      expect(rows.map((item) => item.props.children)).toEqual(['profile.actions.storyArchive']);
      rows[0].props.onPress();
      expect(mockPush).toHaveBeenCalledWith('/stories/archive');
      signInAs('other');
      rows[0].props.onPress();
      expect(mockPush).toHaveBeenCalledTimes(1);
      expect(
        await render({ viewerOperatesAccount: true }, { ...profileData, isFederated: true }),
      ).not.toContain('profile.actions.storyArchive');
    } finally {
      act(() => root.unmount());
      signOutForTests();
    }
  });

  it("offers a signed-in reader lists, starter packs, mute, block and report on someone else's profile", async () => {
    expect(await render({ viewerOperatesAccount: false })).toEqual([
      'poke.action',
      'lists.addTo.menuItem',
      'starterPacks.addTo.menuItem',
      'profile.muteUser',
      'profile.blockUser',
      'profile.reportUser',
    ]);
  });

  it('keeps curation but withholds mute, block and report from an operator', async () => {
    expect(await render({ viewerOperatesAccount: true })).toEqual([
      'lists.addTo.menuItem',
      'starterPacks.addTo.menuItem',
    ]);
  });

  it('gives a signed-out reader no menu at all', async () => {
    mockAuth = { ...mockAuth, canUsePrivateApi: false };
    expect(await render({ viewerOperatesAccount: false })).toBeNull();
  });

  it.each([{ kind: 'channel' as const }, { isFederated: true }])(
    'cannot poke a remote or channel profile %s',
    async (flags) => {
      const rows = await render({ viewerOperatesAccount: false }, { ...profileData, ...flags });
      expect(rows).not.toContain('poke.action');
      expect(mockPoke).toHaveBeenCalledWith(profileData.id, true);
    },
  );

  it('offers the inverse action for an account already poked', async () => {
    mockPoke.mockReturnValue({ poked: true, loading: false, toggle: mockToggle });
    expect(await render({ viewerOperatesAccount: false })).toContain('poke.undoAction');
    expect(mockPoke).toHaveBeenCalledWith(profileData.id, false);
  });
});
