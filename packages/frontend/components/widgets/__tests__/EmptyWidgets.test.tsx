import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { LiveRoomsWidget } from '../LiveRoomsWidget.bloom';
import { toElement } from '@oxy.so/bloom-language/core';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { WhoToFollowWidget } from '../WhoToFollowWidget.bloom';
import { LiveRoomsStore$$shared as liveRooms } from '@/Sources/MentionLive/LiveRoomsStore.bloom';

// The widget reads `LiveRoomsStore.shared`; the tests write its fields. It has no reader here, so
// the widget's poll reads nothing.
function seedLiveRooms(state: { rooms: never[]; hasFetched: boolean; error: string | null }) {
  liveRooms.$set('rooms', state.rooms);
  liveRooms.$set('hasFetched', state.hasFetched);
  liveRooms.$set('error', state.error ?? undefined);
  liveRooms.$set('hiddenRoomIds', []);
}
const mockUseRecommendations = jest.fn();

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  createTokenStyles: () => () => ({}),
  useTheme: () => ({ colors: { text: '#000', textSecondary: '#777' } }),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'button' }));
jest.mock('@oxy.so/bloom/skeleton', () => ({
  Box: 'skeleton-box',
  Circle: 'skeleton-circle',
  Col: 'skeleton-col',
  Row: 'skeleton-row',
  Text: 'skeleton-text',
}));
jest.mock('@oxy.so/bloom/typography', () => ({
  ...jest.requireActual('@oxy.so/bloom/typography'),
  Text: 'text',
}));
jest.mock('@oxy.so/bloom/icons/RiBroadcastLine', () => ({ RiBroadcastLine: 'broadcast-icon' }));
jest.mock('@oxy.so/bloom/icons/RiCustomerServiceLine', () => ({
  RiCustomerServiceLine: 'service-icon',
}));
jest.mock('@/hooks/useRecommendations', () => ({
  useRecommendations: () => mockUseRecommendations(),
}));
jest.mock('@/hooks/useCachedUser', () => ({
  useUserById: () => null,
  useCachedUserSnapshot: () => null,
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/components/ProfileCard', () => ({
  ProfileCard: 'profile-card',
  ProfileCardSkeletonList: 'profile-card-skeleton-list',
}));
jest.mock('../BaseWidget.bloom', () => {
  // `BaseWidget`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ BaseWidget: 'widget' }))() as Record<string, unknown>;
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
  return { ...mod, BaseWidget: asView(mod.BaseWidget) };
});
jest.mock('../WidgetItemMenu.bloom', () => {
  // `WidgetItemMenu`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ WidgetItemMenu: 'widget-item-menu' }))() as Record<string, unknown>;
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
  return { ...mod, WidgetItemMenu: asView(mod.WidgetItemMenu) };
});
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@/utils/shareLink', () => ({ shareLink: jest.fn() }));
jest.mock('@/config', () => ({ WEB_BASE_URL: 'https://mention.example' }));

let renderer: ReactTestRenderer | undefined;

function screen() {
  if (!renderer) throw new Error('EmptyWidgets test renderer is not mounted');
  return renderer;
}

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  jest.clearAllMocks();
});

it('omits live rooms when the settled result is empty or failed', () => {
  for (const result of [
    { rooms: [], hasFetched: true, error: null },
    { rooms: [], hasFetched: true, error: 'offline' },
  ]) {
    seedLiveRooms(result);
    act(() => {
      renderer = TestRenderer.create(toElement(LiveRoomsWidget()));
    });
    expect(screen().toJSON()).toBeNull();
    act(() => renderer?.unmount());
    renderer = undefined;
  }
});

it('omits recommendations when the settled result has no users', () => {
  mockUseRecommendations.mockReturnValue({
    recommendations: [],
    isLoading: false,
    isError: true,
    refetch: jest.fn(),
  });
  act(() => {
    renderer = TestRenderer.create(toElement(WhoToFollowWidget()));
  });
  expect(screen().toJSON()).toBeNull();
});

it('keeps widgets visible while their initial results are loading', () => {
  seedLiveRooms({ rooms: [], hasFetched: false, error: null });
  mockUseRecommendations.mockReturnValue({
    recommendations: [],
    isLoading: true,
    isError: false,
    refetch: jest.fn(),
  });

  act(() => {
    renderer = TestRenderer.create(toElement(LiveRoomsWidget()));
  });
  expect(screen().toJSON()).not.toBeNull();
  act(() => renderer?.unmount());
  renderer = undefined;

  act(() => {
    // The loading skeleton is Bloom's, drawn in a theme.
    renderer = TestRenderer.create(
      <BloomThemeProvider>{toElement(WhoToFollowWidget())}</BloomThemeProvider>,
    );
  });
  // The provider may draw a host of its own: the widget itself is what must be there.
  expect(screen().root.findAllByType('widget' as never)).toHaveLength(1);
});
