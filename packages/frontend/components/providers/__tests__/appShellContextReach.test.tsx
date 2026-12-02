import type React from 'react';
import { useEffect } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient } from '@tanstack/react-query';
import type { OxyServices } from '@oxy.so/core';

import { AppProviders } from '../AppProviders';
import { presentSheet } from '@/utils/sheet';
import { useVideoPlayback } from '@oxy.so/bloom/video-playback';
import { usePostInteractions, type PostInteractions } from '@/components/Feed/postInteractions';
import { signOutForTests } from '@/test-support/accountScope';

(globalThis as { __DEV__?: boolean }).__DEV__ = false;

/**
 * Content authored inside the app shell must RENDER inside it.
 *
 * Two surfaces render content at a position far above where its JSX was written,
 * and React resolves context by render position, not by authoring position:
 *
 * - Bloom's `<SurfaceHost />` renders every presented sheet beside its own
 *   siblings. A `<GifPickerSheet/>` presented by
 *   `components/Compose/ComposeScreen.tsx` therefore mounts wherever that HOST
 *   sits, not where compose sits.
 * - Bloom's NATIVE portal group re-registers `<Portal>` children onto its
 *   `<Outlet/>`, which `app/_layout.tsx` mounts beside `<AuthRouter/>`. (Bloom's
 *   WEB portal is `ReactDOM.createPortal`, which does preserve context, so that
 *   half is native-only.)
 *
 * Both land at the `AppProviders` level, so every app-shell context has to be
 * mounted ABOVE the surface host and above `AppProviders`' own children —
 * not down in `app/(app)/_layout.tsx` where only routed screens can see it.
 *
 * These tests pin that. They render the REAL `AppProviders` and assert from the
 * two positions that actually bit us. Move `AppShellProviders` back inside
 * `(app)/_layout` and the first case fails with the exact production error,
 * "useVideoPlayback must be used inside a <VideoPlaybackProvider>".
 */

// Only the leaves that need a host environment are mocked. Every provider whose
// NESTING this test is about — AppShellProviders and the surface host's place
// in AppProviders — is the real one.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('react-native-gesture-handler', () => ({
  ...jest.requireActual('react-native-gesture-handler'),
  GestureHandlerRootView: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('react-native-keyboard-controller', () => ({
  KeyboardProvider: ({ children }: { children: React.ReactNode }) => children,
}));

// The root status bar reads Bloom's theme; production mounts AppProviders inside BloomProvider.
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ isDark: false }),
}));
jest.mock('@oxy.so/services/ui/one-video', () => ({ OxyOneVideo: () => null }));
jest.mock('@oxy.so/services/ui', () => ({ TermsNoticeBanner: () => null }));
jest.mock('@gemies/sdk/avatar', () => ({ GemieAvatarIcon: () => null }));

// The boot visual AppProviders hands to AccountSwitchReset as its `fallback`.
// A leaf like the others above: it reaches straight into Bloom's ESM-only theme
// and preset-vars entries, which have no host environment here. Its CONTENT is
// irrelevant to context reach — what this suite pins is the provider nesting.
jest.mock('@/components/AppSplashScreen', () => ({
  __esModule: true,
  default: () => null,
}));

// Reanimated's real entry pulls in the worklets native module, which has no host
// here; a minimal stub.
jest.mock('react-native-reanimated', () => ({
  ...jest.requireActual('react-native-reanimated'),
  useSharedValue: (initial: number) => ({ value: initial }),
  useAnimatedReaction: () => {},
  // `TabPagerProvider` settles the bar's highlight onto whatever tab the route
  // ended up on. Nothing here looks at the motion; it just has to be callable.
  withSpring: (value: number) => value,
}));

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => jest.requireMock('expo-router').router,
  usePathname: () => '/',
  useIsFocused: () => true,
  // `TabPagerProvider` reads the router imperatively to pop anything pushed
  // over the tabs before switching. Nothing here selects a tab, so these are
  // only present so the module resolves.
  router: { canDismiss: () => false, dismissAll: () => {}, navigate: () => {}, prefetch: () => {} },
}));

jest.mock('@oxy.so/services/ui/client', () => ({
  OxyProvider: ({ children }: { children: React.ReactNode }) => children,
  // `TabPagerProvider` needs the viewer's handle to recognise `/@<own handle>`
  // as the profile tab (on web `/you` redirects there). Signed out is the
  // simplest true state for a shell-shape test.
  useAuth: () => ({ user: undefined, isAuthResolved: true, canUsePrivateApi: false }),
  useOxy: () => ({ activeSessionId: null }),
}));

// `AccountScopeFollower` (OxyProvider's first child) follows the runtime's
// subject; the real one is ESM-only source with no host here. Signed out, never
// changing: the follower itself stays the real one, in its real position.
jest.mock('@oxy.so/services/runtime', () => {
  const runtime = {
    getSnapshot: () => ({ account: null }),
    subscribe: () => () => {},
  };
  return { useOxyRuntime: () => runtime };
});

jest.mock('react-i18next', () => ({
  I18nextProvider: ({ children }: { children: React.ReactNode }) => children,
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('@/lib/i18n', () => ({ __esModule: true, default: {} }));

// Passthrough on purpose: the boundary sits between the two probe positions, and
// a real one would swallow the very throw these tests assert on, turning a
// precise "no VideoPlaybackProvider" failure into a silent fallback render.
jest.mock('@/components/AppRootErrorBoundary.bloom', () => {
  // `AppRootErrorBoundary`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    AppRootErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
  }))() as Record<string, unknown>;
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
  return { ...mod, AppRootErrorBoundary: asView(mod.AppRootErrorBoundary) };
});

jest.mock('@/components/providers/AccountSwitchReset', () => ({
  AccountSwitchReset: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@/context/LiveRoomContext', () => ({
  LiveRoomControllerProvider: ({ children }: { children: React.ReactNode }) => children,
}));

// The binder resolves the session SDK and the menu's services; the controller it
// binds INTO is the real one, and that is what the reach case below pins.
jest.mock('@/components/Feed/PostInteractionsBinder', () => ({
  PostInteractionsBinder: () => null,
}));
jest.mock('@/hooks/usePostShare', () => ({ sharePost: jest.fn() }));
jest.mock('@/stores/postsStore', () => ({ usePostsStore: { getState: () => ({}) } }));
jest.mock('@/components/Fediverse/FediverseInfoDialog', () => ({
  FediverseInfoDialogProvider: () => null,
}));
jest.mock('@/components/Channels/ChannelInfoDialog.bloom', () => {
  // `ChannelInfoDialogProvider`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    ChannelInfoDialogProvider: () => null,
  }))() as Record<string, unknown>;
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
  return { ...mod, ChannelInfoDialogProvider: asView(mod.ChannelInfoDialogProvider) };
});
jest.mock('@/components/Trust/TrustInfoDialog', () => ({
  TrustInfoDialogProvider: () => null,
}));
jest.mock('@/components/providers/LiveFeatureProviders', () => ({ LiveFeatureHost: () => null }));
jest.mock('@/components/providers/LivePresencePoller', () => ({ LivePresencePoller: () => null }));
jest.mock('@/components/PublicRealtimeBridge', () => ({ PublicRealtimeBridge: () => null }));
/**
 * Pass-through, like the siblings above: this provider resolves the
 * community-note handlers, which reaches the API client and the Oxy session SDK
 * — neither of which a shell-SHAPE test should be booting. What it hands down is
 * covered by `hooks/__tests__/useCommunityNotes.test.tsx`.
 */
jest.mock('@/components/providers/CommunityNoteProvider.bloom', () => {
  // `CommunityNoteProvider`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    CommunityNoteProvider: ({ children }: { children: React.ReactNode }) => children,
  }))() as Record<string, unknown>;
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
  return { ...mod, CommunityNoteProvider: asView(mod.CommunityNoteProvider) };
});

// Mention's destinations run for real — every hook they call must be reachable
// from where the navigation is mounted — over a pass-through Bloom provider,
// which Bloom's own tests cover.
jest.mock('@oxy.so/bloom/tab-pager/expo-router', () => ({
  ...jest.requireActual('@oxy.so/bloom/tab-pager/expo-router'),
  TabPagerProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/hooks/useUnreadCount', () => ({ useUnreadCount: () => 0 }));

// Bloom's surface stack, minus the Dialog: the host draws each presented
// surface inline where it is mounted. The sheet's React POSITION — the only
// thing under test — is identical either way: on native Bloom's portal group
// re-parents the Dialog onto the outlet at this same depth, and on web it is
// `createPortal`, which preserves the host's context.
jest.mock('@oxy.so/bloom/surfaces', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  let stack: ((surface: unknown) => React.ReactNode)[] = [];
  const listeners = new Set<() => void>();
  const surface = { dismiss: () => {}, present: () => Promise.resolve() };
  return {
    ...jest.requireActual('@oxy.so/bloom/surfaces'),
    present: (render: (surface: unknown) => React.ReactNode) => {
      stack = [...stack, render];
      for (const listener of listeners) listener();
      return new Promise(() => {});
    },
    SurfaceHost: () => {
      const entries = R.useSyncExternalStore(
        (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        () => stack,
      );
      return entries.map((render, index) =>
        R.createElement(R.Fragment, { key: index }, render(surface)),
      );
    },
    __reset: () => {
      stack = [];
    },
  };
});

// Every app a case renders is unmounted after it: a host left mounted would
// draw the next case's sheets too.
const mounted: TestRenderer.ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (const renderer of mounted.splice(0)) renderer.unmount();
  });
  jest.requireMock<{ __reset: () => void }>('@oxy.so/bloom/surfaces').__reset();
  signOutForTests();
});

const oxyServices = {} as OxyServices;

function renderApp(children: React.ReactNode): TestRenderer.ReactTestRenderer {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(
      <AppProviders oxyServices={oxyServices} queryClient={new QueryClient()} onAskAlia={() => {}}>
        {children}
      </AppProviders>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  mounted.push(renderer);
  return renderer;
}

/** Presents `content` as a sheet from inside the app tree, exactly as a routed screen does. */
function SheetPusher({ content }: { content: React.ReactNode }) {
  useEffect(() => {
    void presentSheet(() => content);
  }, [content]);
  return null;
}

describe('app-shell contexts reach hoisted content', () => {
  it('lets sheet content use the video playback authority', () => {
    // The reported crash: compose hands the GIF picker to the sheet, the picker
    // renders a <VideoPlayer/>, and the player asks for the playback authority.
    const GifPickerLikeContent = () => {
      useVideoPlayback({ id: 'gif-preview' });
      return null;
    };

    expect(() => renderApp(<SheetPusher content={<GifPickerLikeContent />} />)).not.toThrow();
  });

  it('lets content at the portal-outlet position use the video playback authority', () => {
    // `app/_layout.tsx` mounts <PortalOutlet/> among AppProviders' children, so
    // anything bloom's native portal group re-parents lands at this depth.
    const PortalledContent = () => {
      useVideoPlayback({ id: 'portalled-player' });
      return null;
    };

    expect(() => renderApp(<PortalledContent />)).not.toThrow();
  });

  it('gives a post rendered in a sheet the app post-interaction controller', () => {
    // Feed rows issue every command through one controller (#1103). The sheet
    // renders its content at the surface host's depth, so a post shown
    // in a sheet only reaches the controller if its provider sits above that —
    // below it, the row would silently get the unbound fallback.
    let fromTree: PostInteractions | undefined;
    let fromSheet: PostInteractions | undefined;
    let outsideApp: PostInteractions | undefined;

    const TreeProbe = () => {
      fromTree = usePostInteractions();
      return null;
    };
    const SheetProbe = () => {
      fromSheet = usePostInteractions();
      return null;
    };
    const OutsideProbe = () => {
      outsideApp = usePostInteractions();
      return null;
    };

    renderApp(
      <>
        <TreeProbe />
        <SheetPusher content={<SheetProbe />} />
      </>,
    );
    act(() => {
      TestRenderer.create(<OutsideProbe />);
    });

    expect(fromSheet).toBeDefined();
    expect(fromSheet).toBe(fromTree);
    expect(fromSheet).not.toBe(outsideApp);
  });
});

it('mounts the Oxy terms notice once', () => {
  const { TermsNoticeBanner } = jest.requireMock<{ TermsNoticeBanner: React.ComponentType }>(
    '@oxy.so/services/ui',
  );
  const banners = renderApp(null).root.findAllByType(TermsNoticeBanner);
  expect(banners.map((banner) => banner.props)).toEqual([{ style: { margin: 8 } }]);
});
