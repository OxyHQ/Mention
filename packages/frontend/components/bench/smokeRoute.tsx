/**
 * Draws a route's view in a smoke column as if Expo Router had opened it: at `pathname`, with
 * `params`, and (for a layout) a placeholder where its child route goes.
 *
 * It is Expo Router's own preview mode (the context link previews draw a route in), so the
 * router's hooks answer from here and not from the app's navigation:
 *
 * - `useLocalSearchParams`, `useGlobalSearchParams` and `usePathname` read `params` and
 *   `pathname`;
 * - `useRouter()` is the preview router, whose every move is a no-op with a warning, so a view
 *   that navigates on mount (`live-rooms/live/[id]`) leaves the app where it is;
 * - `<Slot/>` draws `slot`, through a one-route navigator of its own;
 * - `useRoute()` (Bloom's scroll restoration keys on it) names this route;
 * - `useFocusEffect` and `useIsFocused` see a focused screen.
 *
 * The router's modules are reached by path (`expo-router/build/...`, in its `exports`): the
 * contexts are not part of its public API.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch<N>`); never merged.
 */
import { type ReactNode, useMemo } from 'react';
import { Route } from 'expo-router/build/Route';
import { getContextKey } from 'expo-router/build/matchers';
import { PreviewRouteContext } from 'expo-router/build/link/preview/PreviewRouteContext';
import { NavigatorContext } from 'expo-router/build/views/Navigator';
import { NavigationContext } from 'expo-router/build/react-navigation/core/NavigationContext';
import { NavigationContainerRefContext } from 'expo-router/build/react-navigation/core/NavigationContainerRefContext';
import { NavigationRouteContext } from 'expo-router/build/react-navigation/core/NavigationProvider';
import { IsFocusedContext } from 'expo-router/build/react-navigation/core/useIsFocused';

const noop = () => undefined;

/** A focused screen's navigation object that goes nowhere. */
const SMOKE_NAVIGATION = {
  isFocused: () => true,
  addListener: () => noop,
  removeListener: noop,
  getId: () => '',
  getParent: () => undefined,
  getState: () => ({ key: 'smoke', index: 0, routes: [], routeNames: [], type: 'stack' }),
  canGoBack: () => false,
  navigate: noop,
  dispatch: noop,
  goBack: noop,
  reset: noop,
  setParams: noop,
  setOptions: noop,
};

const CHILD_KEY = 'smoke-child';

export interface SmokeRouteProps {
  pathname: string;
  params?: Record<string, string>;
  /** For a layout: what its `<Slot/>` draws. */
  slot?: ReactNode;
  children: ReactNode;
}

export function SmokeRoute({ pathname, params, slot, children }: SmokeRouteProps) {
  const preview = useMemo(
    () => ({ params: params ?? {}, pathname, segments: pathname.split('/').filter(Boolean) }),
    [params, pathname],
  );
  const layout = slot !== undefined;
  const contextKey = `./smoke${pathname === '/' ? '/index' : pathname}${layout ? '/_layout' : ''}.tsx`;
  const node = useMemo(
    () => ({
      type: layout ? ('layout' as const) : ('route' as const),
      contextKey,
      route: pathname,
      children: [],
      dynamic: null,
      loadRoute: () => ({}),
    }),
    [contextKey, layout, pathname],
  );
  const route = useMemo(
    () => ({ key: `smoke:${pathname}`, name: pathname, params: params ?? {} }),
    [params, pathname],
  );
  const navigator = useMemo(
    () => ({
      contextKey: getContextKey(contextKey),
      state: { index: 0, routes: [{ key: CHILD_KEY, name: 'child' }] },
      descriptors: { [CHILD_KEY]: { render: () => slot } },
    }),
    [contextKey, slot],
  );

  return (
    <PreviewRouteContext.Provider value={preview}>
      <Route node={node} params={params ?? {}}>
        <NavigationContainerRefContext.Provider value={SMOKE_NAVIGATION as never}>
          <NavigationContext.Provider value={SMOKE_NAVIGATION as never}>
            <NavigationRouteContext.Provider value={route}>
              <IsFocusedContext.Provider value>
                <NavigatorContext.Provider value={(layout ? navigator : null) as never}>
                  {children}
                </NavigatorContext.Provider>
              </IsFocusedContext.Provider>
            </NavigationRouteContext.Provider>
          </NavigationContext.Provider>
        </NavigationContainerRefContext.Provider>
      </Route>
    </PreviewRouteContext.Provider>
  );
}
