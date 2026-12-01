/**
 * The `[username]` segment's layout, and the screens it used to render itself.
 *
 * The layout used to pick its output from `usePathname()`: `<Slot />` for the
 * profile sub-routes (`/about`, `/followers`, `/following`, `/who-may-know`,
 * `/in-common`) and `<ProfileScreen />` — a plain screen, not a navigator — for
 * the profile itself and its tabs. So while a profile was on screen the segment
 * had NO navigator in the navigation state, and a client-side push into one of
 * its children had to mount one underneath a route the router had already
 * resolved without it. In the web build every route is an async chunk, so the
 * incoming screen suspends before it can commit, the navigator never settles,
 * and it and `usePathname()` chase each other until React aborts the render
 * with "Maximum update depth exceeded" (minified React error #185) and the app
 * error boundary takes over. That is what tapping "Joined" on a profile did.
 *
 * Each tab route draws MentionProfile's profile through its web host
 * (`ProfileWebScreen.bloom`); the layout draws the navigator and nothing else.
 *
 * The invariant that fixes it, and the one asserted here: the navigator this
 * layout renders must not depend on the pathname. The 404 branch may, because
 * it depends only on `username`, which is fixed for a route instance's whole
 * lifetime and therefore cannot appear and disappear underneath a mounted
 * child.
 */
import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { ProfileTab } from '@/components/Profile/types';
import UsernameLayout from '@/app/(app)/[username]/_layout';
import PostsRoute from '@/app/(app)/[username]/index';
import RepliesRoute from '@/app/(app)/[username]/replies';
import MediaRoute from '@/app/(app)/[username]/media';
import VideosRoute from '@/app/(app)/[username]/videos';
import LikesRoute from '@/app/(app)/[username]/likes';
import RepostsRoute from '@/app/(app)/[username]/reposts';
import MentionsRoute from '@/app/(app)/[username]/mentions';
import FeedsRoute from '@/app/(app)/[username]/feeds';
import StarterPacksRoute from '@/app/(app)/[username]/starter_packs';
import ListsRoute from '@/app/(app)/[username]/lists';

let mockUsername: string | undefined = '@nate';
let mockPathname = '/@nate';
let mockMovedTo: { handle: string; actorUri: string } | undefined;

jest.mock('expo-router', () => {
  const React2 = jest.requireActual<typeof import('react')>('react');
  return {
    Slot: () => React2.createElement('MockSlot'),
    Redirect: ({ href }: { href: string }) => React2.createElement('MockRedirect', { href }),
    useLocalSearchParams: () => ({ username: mockUsername }),
    usePathname: () => mockPathname,
    // A `.bloom` route's Screen reads the router (Bloom's panel-aware adapter wraps expo-router's).
    useRouter: () => ({
      push: jest.fn(),
      replace: jest.fn(),
      navigate: jest.fn(),
      back: jest.fn(),
      canGoBack: () => false,
    }),
  };
});

jest.mock('@oxy.so/core', () => ({ getNormalizedUserHandle: jest.fn() }));
jest.mock('@/components/Profile/hooks/useProfileAccount', () => ({
  useProfileAccount: (handle: string) => ({ handle, profileData: { movedTo: mockMovedTo } }),
}));

// Stubbed to recognisable host elements so PRESENCE is asserted against the
// real output tree rather than a spy that is never wired into the code path.
jest.mock('@/components/NotFoundScreen.bloom', () => {
  // `NotFoundScreen`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const React2 = jest.requireActual<typeof import('react')>('react');
    return { __esModule: true, NotFoundScreen: () => React2.createElement('MockNotFound') };
  })() as Record<string, unknown>;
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
  return { ...mod, NotFoundScreen: asView(mod.NotFoundScreen) };
});
jest.mock('@/components/Profile/ProfileWebScreen.bloom', () => {
  // `ProfileWebScreen`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const React2 = jest.requireActual<typeof import('react')>('react');
    return {
      __esModule: true,
      ProfileWebScreen: ({ tab }: { tab?: ProfileTab }) =>
        React2.createElement('MockProfileScreen', { tab }),
    };
  })() as Record<string, unknown>;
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
  return { ...mod, ProfileWebScreen: asView(mod.ProfileWebScreen) };
});
function renderLayout(pathname: string, username: string | undefined) {
  mockPathname = pathname;
  mockUsername = username;
  let created: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    created = TestRenderer.create(<UsernameLayout />);
  });
  if (!created) throw new Error(`layout did not render at ${pathname}`);
  return created;
}

/** Every URL the `[username]` segment serves, profile and sub-route alike. */
const PROFILE_PATHNAMES = [
  '/@nate',
  '/@nate/replies',
  '/@nate/media',
  '/@nate/videos',
  '/@nate/likes',
  '/@nate/reposts',
  '/@nate/mentions',
  '/@nate/feeds',
  '/@nate/starter_packs',
  '/@nate/lists',
  '/@nate/about',
  '/@nate/followers',
  '/@nate/following',
  '/@nate/who-may-know',
  '/@nate/in-common',
  // Federated handles carry a second `@` and a dot; they route through the very
  // same segment, so the invariant has to hold for them too.
  '/@mrlovenstein@mastodon.social',
  '/@mrlovenstein@mastodon.social/about',
];

describe('[username] layout', () => {
  it.each(PROFILE_PATHNAMES)('renders the segment navigator at %s', (pathname) => {
    const renderer = renderLayout(pathname, pathname.split('/')[1]);

    expect(renderer.root.findAllByType('MockSlot' as unknown as React.ComponentType)).toHaveLength(
      1,
    );
    // Nothing but the navigator: a screen rendered here instead of behind the
    // navigator is the shape that broke, whichever screen it is.
    expect(
      renderer.root.findAllByType('MockProfileScreen' as unknown as React.ComponentType),
    ).toHaveLength(0);

    act(() => renderer.unmount());
  });

  it('redirects a moved profile without removing the segment navigator', () => {
    mockMovedTo = { handle: 'new@new.example', actorUri: 'https://new.example/users/new' };
    const renderer = renderLayout('/@old@old.example/about', '@old@old.example');

    expect(
      renderer.root.findByType('MockRedirect' as unknown as React.ComponentType).props.href,
    ).toBe('/@new@new.example');
    expect(renderer.root.findAllByType('MockSlot' as unknown as React.ComponentType)).toHaveLength(
      1,
    );
    act(() => renderer.unmount());
    mockMovedTo = undefined;
  });

  it('renders the same navigator element type for the profile and its sub-routes', () => {
    const profileRenderer = renderLayout('/@nate', '@nate');
    const aboutRenderer = renderLayout('/@nate/about', '@nate');

    // Reconciliation keys on the element TYPE: if these differ, moving between
    // the two URLs unmounts and remounts the navigator underneath the segment.
    expect(profileRenderer.toJSON()).not.toBeNull();
    expect(aboutRenderer.toJSON()).toEqual(profileRenderer.toJSON());

    act(() => profileRenderer.unmount());
    act(() => aboutRenderer.unmount());
  });

  it.each([['nate'], ['robots.txt'], [undefined]])(
    'renders the 404 for the non-profile handle %s',
    (username) => {
      const renderer = renderLayout('/nate', username);

      expect(
        renderer.root.findAllByType('MockNotFound' as unknown as React.ComponentType),
      ).toHaveLength(1);
      expect(
        renderer.root.findAllByType('MockSlot' as unknown as React.ComponentType),
      ).toHaveLength(0);

      act(() => renderer.unmount());
    },
  );
});

describe('[username] tab routes', () => {
  // The tabs the layout used to derive from the pathname. Each is now its own
  // screen, so the URL and the rendered tab cannot drift apart.
  const TAB_ROUTES: readonly { file: string; Route: React.ComponentType; tab: ProfileTab }[] = [
    { file: 'index', Route: PostsRoute, tab: 'posts' },
    { file: 'replies', Route: RepliesRoute, tab: 'replies' },
    { file: 'media', Route: MediaRoute, tab: 'media' },
    { file: 'videos', Route: VideosRoute, tab: 'videos' },
    { file: 'likes', Route: LikesRoute, tab: 'likes' },
    { file: 'reposts', Route: RepostsRoute, tab: 'reposts' },
    { file: 'mentions', Route: MentionsRoute, tab: 'mentions' },
    { file: 'feeds', Route: FeedsRoute, tab: 'feeds' },
    { file: 'starter_packs', Route: StarterPacksRoute, tab: 'starter_packs' },
    { file: 'lists', Route: ListsRoute, tab: 'lists' },
  ];

  it.each(TAB_ROUTES)('route $file renders the profile on the $tab tab', ({ file, Route, tab }) => {
    let created: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      created = TestRenderer.create(<Route />);
    });
    if (!created) throw new Error(`route ${file} did not render`);
    const renderer = created;

    const rendered = renderer.root.findAllByType(
      'MockProfileScreen' as unknown as React.ComponentType,
    );
    expect(rendered).toHaveLength(1);
    expect(rendered[0].props.tab).toBe(tab);

    act(() => renderer.unmount());
  });
});
