import { isValidElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { AppShellSidebarProps } from '@oxy.so/bloom/app-shell';
import { ProfileButton } from '@oxy.so/services/ui/client';

const mockSelectDestination = jest.fn();
const mockCompose = jest.fn();
const mockTheme = {
  mode: 'light',
  colors: {
    text: '#191919',
    background: '#fafafa',
    tertiary: '#c9ff63',
    tertiaryForeground: '#182500',
  },
};
const mockCloseDrawer = jest.fn();
const mockSignIn = jest.fn(() => Promise.resolve());
const mockOpenAccountDialog = jest.fn();
const mockAuth = {
  isAuthenticated: true,
  isAuthResolved: true,
  signIn: () => mockSignIn(),
};

jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => mockTheme,
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/fab', () => ({ Fab: 'Fab' }));
jest.mock('@oxy.so/bloom/sidebar', () => ({ Sidebar: 'Sidebar' }));
jest.mock('@oxy.so/bloom/tab-pager', () => ({
  useTabPager: () => ({ selectDestination: mockSelectDestination }),
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ navigate: jest.fn() }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/services/ui/client', () => ({
  ProfileButton: () => null,
  useAuth: () => mockAuth,
  useOxy: () => ({ openAccountDialog: mockOpenAccountDialog }),
}));
jest.mock('@/assets/logo', () => ({ LogoIcon: 'LogoIcon' }));
jest.mock('@oxy.so/bloom/app-shell', () => ({
  useAppShell: () => ({ closeDrawer: mockCloseDrawer }),
}));

// The mocks above must be installed first.
import { useMentionSidebar } from '../useMentionSidebar';

let sidebar!: AppShellSidebarProps;
function Probe() {
  sidebar = useMentionSidebar({ label: 'New post', icon: () => null, onPress: mockCompose });
  return null;
}

beforeEach(() => {
  mockTheme.mode = 'light';
  mockAuth.isAuthenticated = true;
  mockAuth.isAuthResolved = true;
  mockCloseDrawer.mockClear();
  mockCompose.mockClear();
  mockSignIn.mockClear();
  mockOpenAccountDialog.mockClear();
  mockSelectDestination.mockClear();
});

function renderFooter(collapsed: boolean) {
  act(() => {
    TestRenderer.create(<Probe />);
  });
  const renderFooterProp = sidebar.footer;
  if (typeof renderFooterProp !== 'function') throw new Error('Expected a sidebar footer renderer');
  const renderedFooter = renderFooterProp({ collapsed });
  if (!isValidElement(renderedFooter)) throw new Error('Expected a sidebar footer element');
  let footer!: TestRenderer.ReactTestRenderer;
  act(() => {
    footer = TestRenderer.create(renderedFooter);
  });
  return footer;
}

it('leaves the rows to the destinations and sends the logo Home through them', () => {
  act(() => {
    TestRenderer.create(<Probe />);
  });
  expect(sidebar.items).toBeUndefined();
  act(() => sidebar.logo?.onPress?.());
  expect(mockSelectDestination).toHaveBeenCalledWith('index');
});

it.each([
  ['light', false, '#191919', '#fafafa'],
  ['dark', true, '#c9ff63', '#182500'],
])('renders the sidebar FAB in %s mode', (mode, collapsed, background, foreground) => {
  act(() => {
    TestRenderer.create(<Probe />);
  });

  mockTheme.mode = mode;
  const sidebarElement = sidebar.render?.(sidebar);
  if (!isValidElement(sidebarElement)) throw new Error('Expected a sidebar element');
  let rendered!: TestRenderer.ReactTestRenderer;
  act(() => {
    rendered = TestRenderer.create(sidebarElement);
  });

  const { logo, primaryAction, footer } = rendered.root.findByType('Sidebar' as never).props;
  expect(primaryAction).toBeUndefined();
  let renderedLogo!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderedLogo = TestRenderer.create(logo.icon);
  });
  expect(renderedLogo.root.findByType('LogoIcon' as never).props.color).toBe(background);
  let renderedFooter!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderedFooter = TestRenderer.create(footer({ collapsed }));
  });
  expect(renderedFooter.root.findByType(ProfileButton)).toBeTruthy();
  const action = renderedFooter.root.findByType('Fab' as never);
  expect(action.props).toMatchObject({
    shape: 'circle',
    iconOnly: collapsed,
    label: collapsed ? undefined : 'New post',
    labelStyle: { color: foreground },
    accessibilityLabel: 'New post',
    colors: { background, foreground },
  });
  act(() => action.props.onPress());
  expect(mockCompose).toHaveBeenCalledTimes(1);
});

it('closes the drawer before the Oxy shared add-account flow', () => {
  const footer = renderFooter(false);
  const profile = footer.root.findByType(ProfileButton);
  expect(profile.props.onAddAccount).toBeUndefined();
  act(() => profile.props.onBeforeAddAccount());
  expect(mockCloseDrawer).toHaveBeenCalledTimes(1);
  act(() => profile.props.onNavigateProfile());
  expect(mockCloseDrawer).toHaveBeenCalledTimes(2);
  expect(mockSelectDestination).toHaveBeenCalledWith('you');
});

it('offers create account first and sign in second when signed out', () => {
  mockAuth.isAuthenticated = false;
  const footer = renderFooter(false);
  expect(footer.root.findAllByType(ProfileButton)).toHaveLength(0);
  const buttons = footer.root.findAllByType('Button' as never);
  expect(buttons.map((button) => button.props.children)).toEqual([
    'auth.banner.createAccount',
    'auth.banner.signIn',
  ]);
  act(() => buttons[0]?.props.onPress());
  expect(mockCloseDrawer).toHaveBeenCalledTimes(1);
  expect(mockOpenAccountDialog).toHaveBeenCalledWith('signup');
  expect(mockSignIn).not.toHaveBeenCalled();
  act(() => buttons[1]?.props.onPress());
  expect(mockCloseDrawer).toHaveBeenCalledTimes(2);
  expect(mockSignIn).toHaveBeenCalledTimes(1);
});

it('keeps both account actions when the signed-out sidebar is collapsed', () => {
  mockAuth.isAuthenticated = false;
  const footer = renderFooter(true);
  const buttons = footer.root.findAllByType('Button' as never);
  expect(buttons.map((button) => button.props.accessibilityLabel)).toEqual([
    'auth.banner.createAccount',
    'auth.banner.signIn',
  ]);
  act(() => buttons[0]?.props.onPress());
  expect(mockOpenAccountDialog).toHaveBeenCalledWith('signup');
});
