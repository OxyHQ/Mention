import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { writeClipboardText } from '@oxy.so/bloom/hooks';
import { toast } from '@oxy.so/bloom/toast';
import { DropdownMenuItem } from '@oxy.so/bloom/dropdown-menu';
import type { ProfileData } from '@/hooks/useProfileData';
import { ProfileMoreMenu, type ProfileMoreMenuViewProps } from '../ProfileMoreMenu.bloom';
import { toElement, Embed } from '@oxy.so/bloom-language';

let mockAuth = { canUsePrivateApi: true, oxyServices: { blockUser: jest.fn() } };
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

async function renderRows(props: Omit<ProfileMoreMenuViewProps, 'profileData' | 'children'>) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      toElement(ProfileMoreMenu({ children: Embed(<Text>more</Text>), profileData, ...props })),
    );
  });
  if (renderer.toJSON() === null) return null;
  return renderer.root.findAll(
    (node) => node.type === Text && node.props.accessibilityRole === 'menuitem',
  );
}

async function render(props: Omit<ProfileMoreMenuViewProps, 'profileData' | 'children'>) {
  return (await renderRows(props))?.map((row) => row.props.children) ?? null;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth = { canUsePrivateApi: true, oxyServices: { blockUser: jest.fn() } };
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

  it('keeps curation but withholds mute, block and report from an operator', async () => {
    expect(await render({ viewerOperatesAccount: true, leadingItems: channelSettings })).toEqual([
      'Channel settings',
      'lists.addTo.menuItem',
      'starterPacks.addTo.menuItem',
    ]);
  });

  it('offers sharing and direct copying without a session', async () => {
    mockAuth = { ...mockAuth, canUsePrivateApi: false };
    const onShare = jest.fn();
    const shareUrl = 'https://mention.org/@ana';
    const rows = await renderRows({ viewerOperatesAccount: false, onShare, shareUrl });

    expect(rows?.map((row) => row.props.children)).toEqual([
      'profile.actions.share',
      'postActions.copyLink',
    ]);
    await act(async () => {
      rows?.[1].props.onPress();
    });
    expect(writeClipboardText).toHaveBeenCalledWith(shareUrl);
    expect(toast).toHaveBeenCalledWith('widgetMenu.linkCopied', { type: 'success' });
    expect(onShare).not.toHaveBeenCalled();
    await act(async () => {
      rows?.[0].props.onPress();
    });
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  it('gives a signed-out reader no menu at all', async () => {
    mockAuth = { ...mockAuth, canUsePrivateApi: false };
    expect(await render({ viewerOperatesAccount: false })).toBeNull();
  });

  it('signed out, keeps only rows the caller supplied, never the viewer-account ones', async () => {
    mockAuth = { ...mockAuth, canUsePrivateApi: false };
    expect(await render({ viewerOperatesAccount: false, leadingItems: channelSettings })).toEqual([
      'Channel settings',
    ]);
  });
});
