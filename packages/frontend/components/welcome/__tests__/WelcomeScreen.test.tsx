import { Fragment, type ReactNode } from 'react';
import type { AppShellPanelDefinition } from '@oxy.so/bloom/app-shell';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

const mockReplace = jest.fn();
const mockMutate = jest.fn((_: unknown, options: { onSettled: () => void }) => options.onSettled());
let mockNext: string | undefined;
let mockPanel: { params: { next?: string } } | null = null;
jest.mock('expo-router', () => ({ useRoute: () => ({ params: { next: mockNext } }) }));
jest.mock('@oxy.so/bloom/panel-routing', () => ({ useOptionalPanelRouter: () => mockPanel }));
jest.mock('@/components/deck/DeckColumn', () => ({ DeckColumnContent: () => 'local home' }));

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => ({ replace: mockReplace }),
}));
jest.mock('@/hooks/useWelcome', () => ({
  useCompleteWelcome: () => ({ mutate: mockMutate, isPending: false }),
}));
jest.mock('@/components/settings/settingsRoutes', () => ({ requestSettings: jest.fn() }));
jest.mock('@/components/interests/TopicPicker', () => ({ TopicPicker: () => 'topics' }));
jest.mock('@/components/sharedRouteScreens', () => ({ LazyWhoToFollowTab: () => 'people' }));
jest.mock('../WelcomeStarterPacks', () => ({ WelcomeStarterPacks: () => null }));

jest.mock('@oxy.so/bloom/card', () => {
  const pass = ({ children }: { children?: ReactNode }) => children;
  return { CardHeader: pass, CardBody: pass, CardTitle: pass, CardDescription: pass };
});
jest.mock('@oxy.so/bloom/button', () => {
  const press = ({ children, onPress }: { children: ReactNode; onPress: () => void }) => {
    const { Text } = require('react-native');
    return <Text onPress={onPress}>{children}</Text>;
  };
  return {
    Button: Object.assign(press, { Group: ({ children }: { children: ReactNode }) => children }),
  };
});
jest.mock('@oxy.so/bloom/typography', () => ({
  Title: ({ children }: { children: ReactNode }) => children,
  Text: ({ children }: { children: ReactNode }) => children,
  Muted: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/icons/RiArrowLeftLine', () => ({ RiArrowLeftLine: () => null }));
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: ({ header, bottomBar, children }: Record<string, ReactNode>) => (
    <>
      {header}
      {children}
      {bottomBar}
    </>
  ),
  ScreenScrollView: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/page-header', () => ({
  PageHeader: ({
    leading,
    actions,
    accessory,
  }: {
    leading: ReactNode;
    actions: ReactNode;
    accessory: ReactNode;
  }) => (
    <>
      {leading}
      {actions}
      {accessory}
    </>
  ),
}));
jest.mock('@oxy.so/bloom/wizard', () => ({
  WizardProgress: ({ current }: { current: number }) => `step-${current}`,
}));
jest.mock('@oxy.so/bloom/page-footer', () => ({
  PageFooter: ({ children, actions }: { children: ReactNode; actions: ReactNode }) => (
    <>
      {children}
      {actions}
    </>
  ),
}));

import { WelcomeScreen } from '../WelcomeScreen';
import { WELCOME_HOME, welcomePanels } from '../welcomePanels';

function press(renderer: ReactTestRenderer, label: string) {
  const node = renderer.root.findAll(
    (n) => n.props.onPress && (n.props.children === label || n.props.accessibilityLabel === label),
  )[0];
  if (!node) throw new Error(`no "${label}" control`);
  act(() => node.props.onPress());
}

function text(renderer: ReactTestRenderer): string {
  return JSON.stringify(renderer.toJSON());
}

function mount(next?: string) {
  mockNext = next;
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<WelcomeScreen />);
  });
  return renderer;
}

describe('WelcomeScreen', () => {
  afterEach(() => {
    mockPanel = null;
    jest.clearAllMocks();
  });

  it('walks interests, people and profile, then records it and goes home', () => {
    const renderer = mount();
    expect(text(renderer)).toContain('step-0');
    press(renderer, 'welcome.next');
    expect(text(renderer)).toContain('people');
    press(renderer, 'welcome.back');
    expect(text(renderer)).toContain('topics');
    press(renderer, 'welcome.next');
    press(renderer, 'welcome.next');
    expect(text(renderer)).toContain('welcome.profile.title');
    press(renderer, 'welcome.finish');
    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  it('skips straight to where the person was going, and never off-site', () => {
    press(mount('/p/123'), 'welcome.skip');
    expect(mockReplace).toHaveBeenLastCalledWith('/p/123');
    press(mount('//evil.example'), 'welcome.skip');
    expect(mockReplace).toHaveBeenLastCalledWith('/');
  });

  it('uses the normal context width without applying a second visibility breakpoint', () => {
    const page: AppShellPanelDefinition = {
      id: 'main',
      role: 'main',
      width: 620,
      content: <WelcomeScreen />,
    };
    const panels = welcomePanels(page, 350, true, (home) => home);
    expect(panels.map(({ role }) => role)).toEqual(['main', 'context']);
    expect(panels[1]).toMatchObject({ id: page.id, width: 350, hideBelow: 0 });
    expect(panels[1]?.content).toBe(page.content);
    expect(welcomePanels(page, 350, false, (home) => home)).toEqual([page]);
  });

  it('keeps one keyed Expo route and the current step through compact and wide layouts', () => {
    mockNext = '/explore?q=tea%20%26%20coffee&tab=people#top';
    const home = jest.fn((panel: AppShellPanelDefinition) => panel);
    function view(wide: boolean) {
      const page = { id: 'main', width: 620, content: <WelcomeScreen /> };
      return (
        <>
          {welcomePanels(page, 350, wide, home).map((panel) => (
            <Fragment key={panel.id}>{panel.content}</Fragment>
          ))}
        </>
      );
    }
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(view(false));
    });
    expect(home).not.toHaveBeenCalled();
    const original = renderer.root.findByType(WelcomeScreen);
    press(renderer, 'welcome.next');
    for (const wide of [true, false, true]) {
      act(() => renderer.update(view(wide)));
      expect(renderer.root.findAllByType(WelcomeScreen)).toEqual([original]);
      expect(text(renderer)).toContain('step-1');
      expect(text(renderer)).toContain('people');
    }
    expect(home.mock.calls[0]?.[0]).toMatchObject({
      id: WELCOME_HOME,
      role: 'main',
      width: 620,
      navigation: { initialEntries: [{ key: 'home', name: '/' }] },
    });
    expect(mockMutate).not.toHaveBeenCalled();
    press(renderer, 'welcome.next');
    let settle!: () => void;
    mockMutate.mockImplementationOnce((_, options) => {
      settle = options.onSettled;
    });
    press(renderer, 'welcome.finish');
    act(() => renderer.update(view(false)));
    press(renderer, 'welcome.skip');
    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
    act(() => settle());
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith(mockNext);
  });

  it('uses the local panel destination when a workspace owns the route', () => {
    mockPanel = { params: { next: '/p/inside-panel' } };
    press(mount('/p/other-page'), 'welcome.skip');
    expect(mockReplace).toHaveBeenCalledWith('/p/inside-panel');
  });
});
