import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { writeClipboardText } from '@oxy.so/bloom/hooks';
import { toast } from '@oxy.so/bloom/toast';
import { DropdownMenuItem } from '@oxy.so/bloom/dropdown-menu';
import type { ProfileData } from '@/hooks/useProfileData';
import { ProfileMoreMenu } from '../ProfileMoreMenu.bloom';
import { toElement, Embed } from '@oxy.so/bloom-language';

const signedIn = {
  isAuthenticated: true,
  canUsePrivateApi: true,
  oxyServices: { blockUser: jest.fn() },
};
const signedOut = { ...signedIn, isAuthenticated: false, canUsePrivateApi: false };
let mockAuth = signedIn;
const mockSignIn = jest.fn();
const mockPush = jest.fn();
jest.mock('@/components/auth/useAccountEntry', () => ({
  useAccountEntry: () => ({ signInAccount: mockSignIn }),
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));

jest.mock('@oxy.so/bloom/hooks', () => ({
  writeClipboardText: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: jest.fn(),
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { error: '#f00' } }),
}));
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
const channelSettings = <DropdownMenuItem>Channel settings</DropdownMenuItem>;

type MenuProps = Omit<Parameters<typeof ProfileMoreMenu>[0], 'profileData' | 'children'>;

async function renderRows(props: MenuProps) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      toElement(ProfileMoreMenu({ children: Embed(<Text>more</Text>), profileData, ...props })),
    );
  });
  return renderer.root.findAllByType(DropdownMenuItem);
}

async function render(props: MenuProps) {
  return (await renderRows(props)).map((row) => row.props.children);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth = signedIn;
});

describe('ProfileMoreMenu', () => {
  it("offers a signed-in reader lists, starter packs, mute, block and report on someone else's profile", async () => {
    expect(await render({ viewerOperatesAccount: false })).toEqual([
      'lists.addTo.menuItem',
      'starterPacks.addTo.menuItem',
      'profile.muteUser',
      'profile.blockUser',
      'profile.reportUser',
    ]);
  });

  it('keeps Report visible but disabled for an operator', async () => {
    const rows = await renderRows({ viewerOperatesAccount: true, leadingItems: channelSettings });
    expect(rows.map((row) => row.props.children)).toEqual([
      'Channel settings',
      'lists.addTo.menuItem',
      'starterPacks.addTo.menuItem',
      'profile.reportUser',
    ]);
    expect(rows.at(-1)?.props.disabled).toBe(true);
    expect(rows.at(-1)?.props.onPress).toBeUndefined();
  });

  it('offers sharing and direct copying without a session', async () => {
    mockAuth = signedOut;
    const onShare = jest.fn();
    const shareUrl = 'https://mention.org/@ana';
    const rows = await renderRows({ viewerOperatesAccount: false, onShare, shareUrl });

    expect(rows.slice(0, 2).map((row) => row.props.children)).toEqual([
      'profile.actions.share',
      'postActions.copyLink',
    ]);
    await act(async () => {
      rows[1].props.onPress();
    });
    expect(writeClipboardText).toHaveBeenCalledWith(shareUrl);
    expect(toast).toHaveBeenCalledWith('widgetMenu.linkCopied', { type: 'success' });
    expect(onShare).not.toHaveBeenCalled();
    await act(async () => {
      rows[0].props.onPress();
    });
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  it('opens About from its supplied route', async () => {
    mockAuth = signedOut;
    const rows = await renderRows({ viewerOperatesAccount: false, aboutHref: '/c/ana/about' });
    const about = rows.find((row) => row.props.children === 'profile.about.title');
    expect(about).toBeDefined();
    about?.props.onPress();
    expect(mockPush).toHaveBeenCalledWith('/c/ana/about');
  });

  it('asks signed-out readers to sign in before muting, blocking or reporting', async () => {
    mockAuth = signedOut;
    const rows = await renderRows({ viewerOperatesAccount: false });
    expect(rows.map((row) => row.props.children)).toEqual([
      'profile.muteUser',
      'profile.blockUser',
      'profile.reportUser',
    ]);
    for (const row of rows) {
      expect(row.props.disabled).toBe(false);
      row.props.onPress();
    }
    expect(mockSignIn).toHaveBeenCalledTimes(3);
  });
});
