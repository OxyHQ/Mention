/**
 * Routes that are full-screen, not a page under the app's bar.
 *
 * The pushed composer (`/compose`: a reply, quote, edit or share) is a stack screen above the tabs, so no pager page describes it and
 * `CHROME_HIDDEN_BY_PAGE` never hid the bar for it: the tab bar and the compose
 * FAB sat on the reply composer's own footer (#1140). `/write`, the composer
 * TAB, is not listed: it is a pager page, and the bar fades out over it with
 * the swipe. `/signup` owns its own Create account and Sign in actions; the
 * anonymous invitation would stack a second copy of them over that page.
 */
const FULL_SCREEN_ROUTES = ['/compose', '/welcome', '/signup', '/video-upload'] as const;

export function hidesBottomBar(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return FULL_SCREEN_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

/** Which bottom control is visible: shell navigation or the main panel's invitation. */
export type BottomBarContent = 'tabs' | 'sign-in' | null;

/**
 * The bottom edge: the tab bar for a signed-in reader, the sign-in invitation
 * for an anonymous one, and nothing on a full-screen route. (Bloom hides both
 * while the keyboard is up.) The invitation is owned by the main panel's Screen: its pinned
 * bar reserves its measured height at the end of the column, so nothing it
 * covers is lost and nothing loading above it moves it. Rendered inline after
 * the route instead, every change in the page's height pushed it down the
 * viewport and out of it (#1216 measured it as half the profile's layout
 * shift). Only once auth is resolved: during cold-boot restore
 * `isAuthenticated` is undetermined and would flash the invitation to a reader
 * whose session is about to restore.
 */
export function bottomBarContent({
  pathname,
  isAuthenticated,
  isAuthResolved,
  promoFits,
}: {
  pathname: string | null | undefined;
  isAuthenticated: boolean;
  isAuthResolved: boolean;
  promoFits: boolean;
}): BottomBarContent {
  if (hidesBottomBar(pathname)) return null;
  // The pager fades navigation over camera and write. Keep it available on Clips
  // and /you, where the profile screen already offers its own sign-in action.
  if (
    pathname === '/camera' ||
    pathname === '/write' ||
    pathname === '/you' ||
    pathname === '/clips' ||
    pathname?.startsWith('/clips/')
  )
    return 'tabs';
  if (isAuthenticated) return 'tabs';
  if (!isAuthResolved) return null;
  // The invitation and its legal links stay together. A short window keeps the
  // same navigation as Clips so the promo cannot cover the video controls.
  return promoFits ? 'sign-in' : 'tabs';
}
