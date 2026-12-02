import type { ReactNode } from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

const mockReplace = jest.fn();
const mockMutate = jest.fn((_: unknown, options: { onSettled: () => void }) => options.onSettled());
let mockNext: string | undefined;

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => ({ replace: mockReplace }),
  useLocalSearchParams: () => ({ next: mockNext }),
}));
jest.mock('@/hooks/useWelcome', () => ({
  useCompleteWelcome: () => ({ mutate: mockMutate, isPending: false }),
}));
jest.mock('@/components/settings/settingsRoutes', () => ({ requestSettings: jest.fn() }));
jest.mock('@/components/interests/TopicPicker.bloom', () => {
  // `TopicPicker`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ TopicPicker: () => 'topics' }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, TopicPicker: asView(mod.TopicPicker) };
});
jest.mock('@/components/sharedRouteScreens', () => ({ LazyWhoToFollowTab: () => 'people' }));
jest.mock('../WelcomeStarterPacks.bloom', () => {
  // `WelcomeStarterPacks`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ WelcomeStarterPacks: () => null }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, WelcomeStarterPacks: asView(mod.WelcomeStarterPacks) };
});

jest.mock('@oxy.so/bloom/card', () => {
  const pass = ({ children }: { children?: ReactNode }) => children;
  return {
    ...jest.requireActual('@oxy.so/bloom/card'),
    CardHeader: pass,
    CardBody: pass,
    CardTitle: pass,
    CardDescription: pass,
  };
});
jest.mock('@oxy.so/bloom/button', () => {
  const press = ({ children, onPress }: { children: ReactNode; onPress: () => void }) => {
    const { Text } = require('react-native');
    return <Text onPress={onPress}>{children}</Text>;
  };
  return {
    ...jest.requireActual('@oxy.so/bloom/button'),
    Button: Object.assign(press, { Group: ({ children }: { children: ReactNode }) => children }),
  };
});
jest.mock('@oxy.so/bloom/typography', () => ({
  ...jest.requireActual('@oxy.so/bloom/typography'),
  Title: ({ children }: { children: ReactNode }) => children,
  Text: ({ children }: { children: ReactNode }) => children,
  Muted: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/icons/RiArrowLeftLine', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons/RiArrowLeftLine'),
  RiArrowLeftLine: () => null,
}));
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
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
  ...jest.requireActual('@oxy.so/bloom/page-header'),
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
  ...jest.requireActual('@oxy.so/bloom/wizard'),
  WizardProgress: ({ current }: { current: number }) => `step-${current}`,
}));
jest.mock('@oxy.so/bloom/page-footer', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-footer'),
  PageFooter: ({ children, actions }: { children: ReactNode; actions: ReactNode }) => (
    <>
      {children}
      {actions}
    </>
  ),
}));

import { WelcomeScreen } from '../WelcomeScreen.bloom';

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
  afterEach(() => jest.clearAllMocks());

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
});
