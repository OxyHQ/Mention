import { Dimensions, Platform } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { SharedValue } from 'react-native-reanimated';
import {
  AssistantButton,
  HeaderActions,
  type AssistantButtonProps,
} from '@oxy.so/bloom/page-header';
import { useBottomPromoFits } from '@oxy.so/bloom/bottom-promo';
import { bottomBarContent } from '@/components/shell/bottomBarRoutes';
import { CompactTabsContext } from '@/components/shell/CompactTabsContext';
import { MentionAssistant } from '../MentionAssistant';
import { MentionHomeHeader } from '../MentionHomeHeader';

const mockDrawer = { drawerAvailable: true };
const mockPush = jest.fn();
const mockOpen = jest.fn();
const mockCapture = jest.fn((ref: unknown) => ref);
const mockMute = jest.fn();
let mockRoom = 80;
const mockHangUp = jest.fn();
const mockLauncher = jest.fn();
let mockDraftAllowed = true;
let mockVisible = true;
jest.mock('react-native-worklets', () => jest.requireActual('react-native-worklets/src/mock'));
jest.mock('react-native-reanimated', () => {
  const { Animated, Easing } = jest.requireActual<typeof import('react-native')>('react-native');
  return { __esModule: true, default: Animated, Easing, ReduceMotion: { System: 'system' } };
});
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args?: { handle?: string }) => (args?.handle ? `${key}:${args.handle}` : key),
  }),
}));
jest.mock('@gemies/sdk/ask/lean', () => ({
  useAskGemie: () => ({
    openLauncher: mockOpen,
    toggleMute: mockMute,
    canSuggestDraft: mockDraftAllowed,
    endVoice: mockHangUp,
  }),
  useAskGemieLauncher: (props: { visible: boolean }) => mockLauncher(props),
}));
jest.mock('@oxy.so/bloom/bottom-sheet', () => ({
  captureSheetOrigin: (ref: unknown) => mockCapture(ref),
}));
jest.mock('@oxy.so/bloom/screen', () => ({ useScreenVisible: () => mockVisible }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: {}, mode: 'light' }) }));
jest.mock('@oxy.so/bloom/app-shell/hooks', () => ({ useAppShell: () => mockDrawer }));
jest.mock('@oxy.so/bloom/button', () => ({
  Button: Object.assign(() => null, { Group: () => null }),
}));
jest.mock('@oxy.so/bloom/page-header', () => ({
  PageHeader: ({ actions }: { actions: React.ReactNode }) => actions,
  HeaderActions: () => null,
  AssistantButton: ({ trailing }: AssistantButtonProps) => trailing?.(mockRoom, 44) ?? null,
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
  mockDraftAllowed = true;
  mockVisible = true;
  mockRoom = 80;
  mockLauncher.mockReset();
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
      const launcher = tree.root.findByType(AssistantButton);
      const actions = tree.root.findAllByType(HeaderActions)[0]?.props.actions ?? [];
      return [
        launcher.props.testID.replace('mention-home-', ''),
        ...actions
          .filter((action: { visible?: boolean }) => action.visible !== false)
          .map((action: { id: string }) => action.id),
      ];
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

function mountAssistant() {
  let tree!: ReactTestRenderer;
  function render() {
    const element = (
      <CompactTabsContext.Provider value={false}>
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
    act(() => {
      if (tree) tree.update(element);
      else tree = create(element);
    });
    return tree.root.findByType(AssistantButton).props as AssistantButtonProps;
  }
  const props = render();
  return {
    props,
    render,
    commands: () => tree.root.findByType(HeaderActions).props,
    unmount: () => act(() => tree.unmount()),
  };
}

it('opens the same access or conversation on the title and only asks the SDK for drafts on a suggestion', () => {
  const home = mountAssistant();
  expect(home.props.label).toBe('header.askGemies');
  expect(home.props.suggestions).toEqual([
    'header.gemies.suggestions.idea.text',
    'header.gemies.suggestions.start.text',
  ]);
  expect(mockOpen).not.toHaveBeenCalled();
  const origin = home.props.ref;
  expect(origin).toEqual({ current: null });
  home.props.onPress();
  const pressed = { current: null, width: 227 };
  mockCapture.mockReturnValueOnce(pressed);
  home.props.onPress(0);
  home.props.onPress(1);
  expect(mockCapture).toHaveBeenLastCalledWith(origin);
  expect(mockOpen.mock.calls).toEqual([
    [origin],
    [pressed, 'header.gemies.suggestions.idea.draft'],
    [origin, 'header.gemies.suggestions.start.draft'],
  ]);
  mockDraftAllowed = false;
  const busy = home.render();
  expect(busy.ref).toBe(origin);
  expect(busy.paused).toBe(true);
  busy.onPress(1);
  expect(mockOpen).toHaveBeenLastCalledWith(origin);
  home.unmount();
});

it('resumes a minimised session, distinguishes speaker from transcript role, and keeps hang-up separate', () => {
  const state = {
    mode: 'voice',
    role: 'user',
    speaker: 'alia',
    phraseId: 'u1',
    text: 'A private line',
  };
  mockLauncher.mockReturnValue(state);
  const home = mountAssistant();
  expect(mockLauncher).toHaveBeenLastCalledWith({ visible: true });
  expect(home.props.activity).toEqual({
    speaker: 'assistant',
    label: 'header.gemies.restore',
    text: 'header.gemies.you · A private line',
    microphone: 'pending',
    phraseId: 'u1',
  });
  expect(home.commands().availableWidth).toBe(80);
  home.props.onPress(0);
  expect(mockOpen.mock.calls).toEqual([[home.props.ref]]);
  expect(home.commands().actions.some((action: { id: string }) => action.id === 'toggle-mic')).toBe(
    false,
  );
  const end = home.commands().actions.find((action: { id: string }) => action.id === 'end-voice');
  expect(end.visible).toBe(true);
  end.onPress();
  expect(mockHangUp).toHaveBeenCalledTimes(1);
  mockRoom = 200;
  for (const isMuted of [true, false]) {
    mockLauncher.mockReturnValue({ ...state, isMuted, speaker: 'user' });
    expect(home.render().activity).toMatchObject({
      microphone: isMuted ? 'muted' : 'live',
      speaker: 'user',
      label: isMuted
        ? 'header.gemies.restore · header.gemies.muted'
        : 'header.gemies.restore · header.gemies.live',
    });
    const toggle = home
      .commands()
      .actions.find((action: { id: string }) => action.id === 'toggle-mic');
    expect(toggle.label).toEqual(isMuted ? 'header.gemies.unmute' : 'header.gemies.mute');
    toggle.onPress();
  }
  expect(mockMute).toHaveBeenCalledTimes(2);
  mockLauncher.mockReturnValue({ ...state, mode: 'reply', text: '' });
  expect(home.render().activity).toMatchObject({
    label: 'header.gemies.answering',
    text: 'header.gemies.answering',
    microphone: undefined,
  });
  expect(home.commands().actions[0].visible).toBe(false);
  mockVisible = false;
  mockLauncher.mockReturnValue(null);
  const hidden = home.render();
  expect(mockLauncher).toHaveBeenLastCalledWith({ visible: false });
  expect(hidden.activity).toBeUndefined();
  hidden.onPress();
  expect(mockOpen).toHaveBeenCalledTimes(1);
  home.unmount();
});

it('offers only a draft for the current profile and prioritises a minimised call over a profile prompt', () => {
  let tree!: ReactTestRenderer;
  const render = (handle: string) => {
    const page = <MentionAssistant profileHandle={handle} />;
    act(() => {
      if (tree) tree.update(page);
      else tree = create(page);
    });
    return tree.root.findByType(AssistantButton).props as AssistantButtonProps;
  };
  const first = render('sample');
  expect(first.compact).toBe(true);
  expect(first.label).toBe('profile.actions.askGemies:sample');
  expect(first.suggestions).toBeUndefined();
  expect(first.trailing).toBeUndefined();
  expect(mockOpen).not.toHaveBeenCalled();
  first.onPress();
  expect(mockOpen).toHaveBeenLastCalledWith(first.ref, 'profile.askGemies.prompt:sample');
  const other = render('other@example.test');
  other.onPress();
  expect(mockOpen).toHaveBeenLastCalledWith(
    other.ref,
    'profile.askGemies.prompt:other@example.test',
  );
  mockDraftAllowed = false;
  render('blocked').onPress();
  expect(mockOpen).toHaveBeenLastCalledWith(other.ref);
  mockDraftAllowed = true;
  mockLauncher.mockReturnValue({
    mode: 'voice',
    role: 'alia',
    speaker: 'alia',
    text: 'A reply',
    isMuted: false,
    phraseId: 'a',
  });
  const resumed = render('sample');
  resumed.onPress();
  expect(mockOpen).toHaveBeenLastCalledWith(other.ref);
  const commands = tree.root.findByType(HeaderActions).props.actions;
  expect(commands.map((command: { id: string }) => command.id)).toEqual(['end-voice']);
  commands[0].onPress();
  expect(mockHangUp).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});
