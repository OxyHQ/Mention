import { Dimensions, Platform } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { SharedValue } from 'react-native-reanimated';
import { HeaderActions } from '@oxy.so/bloom/page-header';
import { useBottomPromoFits } from '@oxy.so/bloom/bottom-promo';
import { bottomBarContent } from '@/components/shell/bottomBarRoutes';
import { CompactTabsContext } from '@/components/shell/CompactTabsContext';
import { MentionHomeHeader } from '../MentionHomeHeader';

const mockDrawer = { drawerAvailable: true };
const mockPush = jest.fn();
const mockAsk = jest.fn();
jest.mock('react-native-worklets', () => jest.requireActual('react-native-worklets/src/mock'));
jest.mock('react-native-reanimated', () => {
  const { Animated, Easing } = jest.requireActual<typeof import('react-native')>('react-native');
  return { __esModule: true, default: Animated, Easing, ReduceMotion: { System: 'system' } };
});
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@gemies/sdk/ask/lean', () => ({ useAskGemie: () => ({ ask: mockAsk }) }));
jest.mock('@gemies/sdk/avatar', () => ({ GemieAvatarIcon: () => null }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: {}, mode: 'light' }) }));
jest.mock('@oxy.so/bloom/app-shell/hooks', () => ({ useAppShell: () => mockDrawer }));
jest.mock('@oxy.so/bloom/button', () => ({
  Button: Object.assign(() => null, { Group: () => null }),
}));
jest.mock('@oxy.so/bloom/page-header', () => ({
  PageHeader: ({ actions }: { actions: React.ReactNode }) => actions,
  HeaderActions: () => null,
}));
jest.mock('../HomeMarkButton', () => ({ HomeMarkButton: () => null }));
jest.mock('../MentionLoadingMark', () => ({ MentionLoadingMark: () => null }));

function Home({ signedIn }: { signedIn: boolean }) {
  const bottom = bottomBarContent({
    pathname: '/',
    isAuthResolved: true,
    isAuthenticated: signedIn,
    promoFits: useBottomPromoFits(),
  });
  return (
    <CompactTabsContext.Provider value={bottom === 'tabs'}>
      <MentionHomeHeader
        refreshing={false}
        progress={{ value: 0 } as SharedValue<number>}
        tabsId="home"
        tabsOpen
        onRefresh={jest.fn()}
        onToggleTabs={jest.fn()}
      />
    </CompactTabsContext.Provider>
  );
}

const originalPlatform = Platform.OS;
afterEach(() => {
  Platform.OS = originalPlatform;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it.each(['ios', 'web'] as const)(
  'offers Activity once in compact %s and keeps the wide header action',
  (platform) => {
    Platform.OS = platform;
    const size = { ...Dimensions.get('window'), width: 355, height: 790 };
    jest.spyOn(Dimensions, 'get').mockImplementation(() => size);
    let tree!: ReactTestRenderer;

    function render({
      drawer,
      height,
      signedIn = false,
      bottomInset = 0,
    }: {
      drawer: boolean;
      height: number;
      signedIn?: boolean;
      bottomInset?: number;
    }) {
      mockDrawer.drawerAvailable = drawer;
      size.width = drawer ? 355 : 1440;
      size.height = height;
      const page = (
        <SafeAreaInsetsContext.Provider value={{ top: 0, left: 0, right: 0, bottom: bottomInset }}>
          <Home signedIn={signedIn} />
        </SafeAreaInsetsContext.Provider>
      );
      act(() => {
        if (tree) tree.update(page);
        else tree = create(page);
      });
      const actions = tree.root.findByType(HeaderActions).props.actions;
      return actions
        .filter((action: { visible?: boolean }) => action.visible !== false)
        .map((action: { id: string }) => action.id);
    }

    expect(render({ drawer: true, height: 790 })).toEqual(['ask', 'activity']);
    const actions = tree.root.findByType(HeaderActions).props.actions;
    act(() => actions.find((action: { id: string }) => action.id === 'activity').onPress());
    expect(mockPush).toHaveBeenCalledWith('/activity');
    expect(render({ drawer: true, height: 319 })).toEqual(['ask']);
    expect(render({ drawer: true, height: 320 })).toEqual(['ask', 'activity']);
    expect(render({ drawer: true, height: 330, bottomInset: 20 })).toEqual(['ask']);
    expect(render({ drawer: true, height: 790, signedIn: true })).toEqual(['ask']);
    expect(render({ drawer: false, height: 319 })).toEqual(['ask', 'activity']);
    expect(render({ drawer: false, height: 790, signedIn: true })).toEqual(['ask', 'activity']);
    act(() => tree.unmount());
  },
);
