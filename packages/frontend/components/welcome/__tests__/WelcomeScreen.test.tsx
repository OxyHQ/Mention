import '@/test-support/nativeBloomMotion';
import { Fragment } from 'react';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import type { AppShellPanelDefinition } from '@oxy.so/bloom/app-shell';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';

import { useHardwareBack } from '@oxy.so/bloom/overlay/back';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { feedColumns } from '@/components/shell/feedColumns';
import { WelcomeScreen } from '../WelcomeScreen';
import { WELCOME_PANEL, welcomePanels } from '../welcomePanels';

const mockReplace = jest.fn();
const mockPost = jest.fn();
const mockEdit = jest.fn();
const mockAvatar = jest.fn();
const mockList = jest.fn();
const mockGet = jest.fn();
const mockFollow = jest.fn();
const mockButton = jest.fn();
let mockRoute: Record<string, string> = {};
let mockPanel: { params: { next?: string } } | null = null;
const account = {
  id: 'reader-a',
  avatar: '',
  username: 'reader',
  name: { displayName: 'Reader' },
  bio: '',
};
let mockUser: typeof account | null;
let mockFocused = true;
const mockAuth = () => ({
  user: mockUser,
  canUsePrivateApi: !!mockUser,
  openAvatarPicker: mockAvatar,
  showBottomSheet: mockEdit,
  oxyServices: {
    http: { getSessionEpoch: () => 1 },
    follows: { list: mockList, followMany: mockFollow },
  },
});
jest.mock('@oxy.so/bloom/toast', () => ({ toast: { error: jest.fn() } }));
jest.mock('@oxy.so/bloom/hooks', () => ({
  ...jest.requireActual('@oxy.so/bloom/hooks'),
  usePrefersReducedMotion: () => true,
}));
jest.mock('expo-router', () => ({ useRoute: () => ({ params: mockRoute }) }));
jest.mock('@oxy.so/bloom/panel-routing', () => ({ useOptionalPanelRouter: () => mockPanel }));
jest.mock('@oxy.so/bloom/overlay/back', () => ({ useHardwareBack: jest.fn() }));
jest.mock('@/components/deck/DeckColumn', () => ({ DeckColumnContent: () => 'local home' }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args?: { count?: number; topic?: string }) =>
      args?.topic ?? (args?.count == null ? key : `${key}-${args.count}`),
    i18n: { resolvedLanguage: 'en' },
  }),
}));
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => ({ replace: mockReplace }),
  useIsFocused: () => mockFocused,
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => mockAuth(),
  useSeedFollowTargets: () => jest.fn(),
  useFollow: () => ({ followData: {}, setFollowStatusForUser: mockButton }),
}));
jest.mock('@/services/topicService', () => ({
  topicService: { getCategories: async () => [{ slug: 'art', displayName: 'Art' }] },
}));
jest.mock('@/services/starterPacksService', () => ({
  starterPacksService: { list: async () => ({ items: [] }) },
}));
jest.mock('@/hooks/useRecommendations', () => ({
  useRecommendations: () => ({ recommendations: [] }),
}));
jest.mock('@/lib/recommendationFilters', () => ({ getRecommendationFilters: jest.fn() }));
jest.mock('@/components/ProfileCard', () => ({
  ProfileCard: () => null,
  ProfileCardSkeletonList: () => null,
}));
jest.mock('@/components/ui/AccountAvatar', () => ({ AccountAvatar: () => null }));
jest.mock('@/components/ui/AccountAvatarGroup', () => ({ AccountAvatarGroup: () => null }));
jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
  isNotFoundError: () => false,
}));
jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));

let tree: ReactTestRenderer;
let client: QueryClient;
const home = jest.fn((panel: AppShellPanelDefinition) => panel);
function view(wide = false) {
  const page = { id: 'main', width: 620, content: <WelcomeScreen /> };
  return (
    <SafeAreaInsetsContext.Provider value={{ top: 0, left: 0, bottom: 0, right: 0 }}>
      <BloomThemeProvider fonts={false}>
        <QueryClientProvider client={client}>
          {welcomePanels(page, wide, home).map((panel) => (
            <Fragment key={panel.id}>{panel.content}</Fragment>
          ))}
        </QueryClientProvider>
      </BloomThemeProvider>
    </SafeAreaInsetsContext.Provider>
  );
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
  });
}

async function mount() {
  await act(async () => {
    tree = TestRenderer.create(view());
  });
  await settle();
}

async function press(label: string) {
  const node = tree.root.findAll(
    (n) =>
      typeof n.props.onPress === 'function' &&
      (n.props.children === label ||
        n.props.accessibilityLabel === label ||
        n.props.title === label),
  )[0];
  if (!node) throw new Error(`No control for ${label}`);
  await act(async () => {
    node.props.onPress();
  });
  await settle();
}

const text = () => JSON.stringify(tree.toJSON());
const progress = () => tree.root.find((n) => n.props.steps && n.props.hideTitle).props;
beforeEach(() => {
  mockUser = account;
  signInAs(account.id);
  mockFocused = true;
  mockPanel = null;
  mockRoute = {};
  mockGet.mockResolvedValue({ data: {} });
  mockList.mockResolvedValue({ follows: [] });
  mockPost.mockResolvedValue({ data: {} });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => tree?.unmount());
  client.clear();
  signOutForTests();
  jest.clearAllMocks();
});

it('keeps a live Oxy profile step after fields are filled and completes once before leaving', async () => {
  await mount();
  expect(progress().steps).toHaveLength(3);
  expect(progress().currentProgress).toBe(1);
  await press('welcome.skip');
  expect(progress().current).toBe(1);
  act(() =>
    tree.root.find((n) => n.props.backLabel === 'welcome.back' && n.props.accessory).props.onBack(),
  );
  expect(progress().current).toBe(0);
  await press('welcome.skip');
  await press('welcome.skip');
  expect(text()).toContain('welcome.profile.title');
  await press('settings.profile.name');
  expect(mockEdit).toHaveBeenCalledWith({
    screen: 'EditProfileField',
    props: { fieldType: 'displayName' },
  });
  await press('settings.profile.bio');
  expect(mockEdit).toHaveBeenCalledWith({
    screen: 'EditProfileField',
    props: { fieldType: 'bio' },
  });
  await press('settings.profile.photo');
  expect(mockAvatar).toHaveBeenCalledTimes(1);
  mockUser = { ...account, bio: 'Live bio', avatar: 'avatar-id' };
  act(() => tree.update(view()));
  expect(text()).toContain('Live bio');
  expect(progress().steps).toHaveLength(3);
  await press('welcome.next');
  expect(text()).toContain('welcome.done.title');
  expect(mockPost).toHaveBeenCalledWith('/profile/settings/welcome');
  expect(mockReplace).not.toHaveBeenCalled();
  await press('welcome.done.cta');
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith('/');
});

it('leaves via Not now even if recording completion fails, honoring panel destinations and rejecting external ones', async () => {
  mockRoute = { next: '//other.example' };
  mockPost.mockRejectedValueOnce(new Error('offline'));
  await mount();
  await press('welcome.notNow');
  expect(mockReplace).toHaveBeenCalledWith('/');
  mockPanel = { params: { next: '/p/inside-panel' } };
  act(() => tree.update(view()));
  await press('welcome.notNow');
  expect(mockReplace).toHaveBeenLastCalledWith('/p/inside-panel');
});

it.each(['', '1', 'yes'])('keeps preview=%s local and locks the Oxy editors', async (preview) => {
  mockRoute = { preview };
  await mount();
  expect(text()).toContain('welcome.preview');
  await press('Art');
  expect(text()).toContain('welcome.done.topics-1');
  await press('welcome.next');
  await press('welcome.skip');
  expect(text()).toContain('welcome.profile.bioPlaceholder');
  expect(
    tree.root.findAll((n) => n.props.title === 'settings.profile.bio' && !!n.props.onPress),
  ).toHaveLength(0);
  await press('welcome.next');
  await press('welcome.done.cta');
  expect(mockPost).not.toHaveBeenCalled();
  expect(mockList).not.toHaveBeenCalled();
  expect(mockEdit).not.toHaveBeenCalled();
});

it('never resolves private data or writes as a guest', async () => {
  mockUser = null;
  signInAs(null);
  await mount();
  expect(progress().steps).toHaveLength(2);
  await press('Art');
  await press('welcome.next');
  await press('welcome.skip');
  await press('welcome.done.cta');
  expect(mockReplace).toHaveBeenCalledWith('/');
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockList).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

it('revisits just the feed in mode=feed without completing onboarding', async () => {
  mockRoute = { mode: 'feed', preview: 'false', next: '/settings/interests' };
  await mount();
  expect(progress().steps).toHaveLength(2);
  expect(mockList).toHaveBeenCalledTimes(1);
  await press('welcome.skip');
  await press('welcome.skip');
  await press('welcome.finish');
  expect(mockPost).not.toHaveBeenCalled();
  expect(mockReplace).toHaveBeenCalledWith('/settings/interests');
});

it('preserves one route and current step across compact and wide layouts with the original escaped next and fragment', async () => {
  const next = '/explore?q=tea%20%26%20coffee&tab=people#top';
  mockRoute = { next, preview: '0' };
  mockUser = { ...account, bio: 'Set', avatar: 'photo' };
  await mount();
  const original = tree.root.findByType(WelcomeScreen);
  expect(home).not.toHaveBeenCalled();
  await press('welcome.skip');
  const back = jest.mocked(useHardwareBack).mock.calls.at(-1)?.[0];
  expect(back).toBeInstanceOf(Function);
  for (const wide of [true, false, true]) {
    act(() => tree.update(view(wide)));
    expect(tree.root.findAllByType(WelcomeScreen)).toEqual([original]);
    expect(progress().current).toBe(1);
  }
  expect(home.mock.calls[0]?.[0]).toMatchObject({
    id: 'main',
    role: 'main',
    width: 620,
    navigation: { initialEntries: [{ key: 'home', name: '/' }] },
  });
  act(() => back?.());
  expect(progress().current).toBe(0);
  expect(jest.mocked(useHardwareBack).mock.calls.at(-1)?.[0]).toBeUndefined();
  await press('welcome.skip');
  await press('welcome.skip');
  await press('welcome.finish');
  expect(mockReplace).toHaveBeenCalledWith(next);
  expect(mockPost).toHaveBeenCalledTimes(1);
});

it('does not complete or navigate a replacement account during an old submission', async () => {
  let resolve!: () => void;
  mockPost.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = () => done({ data: {} });
      }),
  );
  await mount();
  await press('welcome.notNow');
  await press('welcome.notNow');
  expect(mockPost).toHaveBeenCalledTimes(1);
  mockUser = { ...account, id: 'reader-b' };
  signInAs('reader-b');
  act(() => tree.update(view()));
  resolve();
  await settle();
  expect(mockReplace).not.toHaveBeenCalled();
  expect(progress().current).toBe(0);
});

it('gives the route the widget column without a post inspector or a second visibility breakpoint', () => {
  const page: AppShellPanelDefinition = {
    id: 'main',
    role: 'main',
    width: 620,
    content: <WelcomeScreen />,
  };
  const panels = welcomePanels(page, true, (entry) => entry);
  expect(panels.map(({ role }) => role)).toEqual(['main', 'detail']);
  expect(panels[1]).toMatchObject({ id: WELCOME_PANEL, width: feedColumns.width, minWidth: 240 });
  expect(panels[1]?.content).toBe(page.content);
  expect(panels[1]?.group).toBeUndefined();
  expect(panels[1]?.hideBelow).toBeUndefined();
  expect(welcomePanels(page, false, (entry) => entry)).toMatchObject([
    { id: WELCOME_PANEL, width: page.width, content: page.content },
  ]);
});
