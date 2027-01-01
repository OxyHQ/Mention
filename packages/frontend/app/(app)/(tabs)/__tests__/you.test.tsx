import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { OxyAuthPrompt } from '@oxy.so/services/ui/client';
import { Redirect } from '@/lib/navigation/router';
import ProfileScreen from '@/components/ProfileScreen';
import { ProfileSkeleton } from '@/components/Profile/ProfileSkeleton';
import YouTab from '../you';
import YouTabWeb from '../you.web';

const mockSession = {
  isAuthResolved: false,
  isPrivateApiPending: false,
  canUsePrivateApi: false,
  user: null as { username: string } | null,
};

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => mockSession,
  OxyAuthPrompt: () => null,
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: ({ header, children }: { header: React.ReactNode; children: React.ReactNode }) => (
    <>
      {header}
      {children}
    </>
  ),
  ScreenScrollView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('@/lib/navigation/router', () => ({ Redirect: () => null }));
jest.mock('@/components/ProfileScreen', () => () => null);
jest.mock('@/components/Profile/ProfileSkeleton', () => ({ ProfileSkeleton: () => null }));

it.each([
  ['native', YouTab],
  ['web', YouTabWeb],
] as const)(
  'keeps the %s profile tab navigable through restore, sign-in and sign-out',
  (platform, Tab) => {
    mockSession.isAuthResolved = false;
    mockSession.isPrivateApiPending = false;
    mockSession.canUsePrivateApi = false;
    mockSession.user = null;
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(<Tab />);
    });
    expect(tree.root.findAllByType(ProfileSkeleton)).toHaveLength(1);
    expect(tree.root.findAllByType(OxyAuthPrompt)).toHaveLength(0);

    mockSession.isAuthResolved = true;
    mockSession.isPrivateApiPending = true;
    mockSession.user = { username: 'restoring' };
    act(() => tree.update(<Tab />));
    expect(tree.root.findAllByType(ProfileSkeleton)).toHaveLength(1);
    expect(tree.root.findAllByType(OxyAuthPrompt)).toHaveLength(0);
    expect(tree.root.findAllByType(Redirect)).toHaveLength(0);

    function expectVisitorScreen() {
      const screen = tree.root.findByType(Screen);
      expect(screen.props.scroll).toBe('auto');
      expect(screen.findByType(PageHeader).props).toMatchObject({
        title: 'sidebar.profile',
        onBack: null,
      });
      const scroller = screen.findByType(ScreenScrollView);
      expect(scroller.findByType(OxyAuthPrompt).props).toMatchObject({
        label: 'profile.signInRequired',
        description: 'profile.signInRequiredDesc',
      });
      expect(tree.root.findAllByType(Redirect)).toHaveLength(0);
      expect(tree.root.findAllByType(ProfileScreen)).toHaveLength(0);
    }

    mockSession.isPrivateApiPending = false;
    mockSession.user = null;
    act(() => tree.update(<Tab />));
    expectVisitorScreen();

    mockSession.canUsePrivateApi = true;
    mockSession.user = { username: '' };
    act(() => tree.update(<Tab />));
    expectVisitorScreen();

    mockSession.user = { username: 'reader' };
    act(() => tree.update(<Tab />));
    expect(tree.root.findAllByType(OxyAuthPrompt)).toHaveLength(0);
    expect(tree.root.findAllByType(Screen)).toHaveLength(0);
    if (platform === 'native') {
      expect(tree.root.findByType(ProfileScreen).props).toMatchObject({
        username: 'reader',
        isRootTab: true,
      });
      expect(tree.root.findAllByType(Redirect)).toHaveLength(0);
    } else {
      expect(tree.root.findByType(Redirect).props.href).toBe('/@reader');
      expect(tree.root.findAllByType(ProfileScreen)).toHaveLength(0);
    }

    mockSession.canUsePrivateApi = false;
    act(() => tree.update(<Tab />));
    expectVisitorScreen();
    act(() => tree.unmount());
  },
);
