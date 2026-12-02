import { Redirect, useLocalSearchParams, Slot } from '@/lib/navigation/router';
import { NotFoundScreen } from '@/components/NotFoundScreen.bloom';
import { useProfileAccount } from '@/components/Profile/hooks/useProfileAccount';
import { movedProfileHref } from '@/components/Profile/profileRoute';
import { toElement } from '@oxy.so/bloom-language/core';

/**
 * The `[username]` segment's navigator.
 *
 * It renders `<Slot />` — a navigator — for every profile URL, and the screen
 * files in this directory render the surfaces themselves. That split is not
 * cosmetic. A layout that swaps its navigator for a plain screen leaves the
 * segment with no navigator in the navigation state, so a client-side push into
 * one of its children has to mount one underneath a route the router already
 * resolved without it. In the web build — where every route is an async chunk,
 * so the incoming screen suspends before it can commit — that mount and the
 * `usePathname()` it feeds chase each other until React aborts the render with
 * "Maximum update depth exceeded" (minified React error #185). Tapping "Joined"
 * on a profile did exactly that; so did every other link into `/about`,
 * `/followers`, `/following`, `/who-may-know` and `/in-common`.
 *
 * The 404 below is the one branch that is not a navigator, and it is safe where
 * a pathname-keyed branch is not: `[username]` doubles as the app's catch-all
 * for unknown single-segment paths, and whether a handle is `@`-prefixed is
 * fixed for the lifetime of a route instance. It cannot appear and disappear
 * underneath a mounted child the way the pathname could.
 *
 * Every route this segment serves is FLAT — the tab files and `lane/[laneId]`
 * sit beside `/about`, `/followers`, `/following`, `/connections`, `/in-common`
 * and `/who-may-know`, with no group between them. Each draws its own screen:
 * a tab is MentionProfile's `ProfileScreen` (`ProfileWebScreen.bloom`, the same
 * file Android draws), the others their own header and back arrow. Grouping the
 * tabs was tried, shipped and reverted: `router.push('/@handle')` from another
 * profile created a `[username]` entry with no nested state, and its child
 * navigator settled on `about`.
 */
function ProfileMoveRedirect({ username }: { username: string }) {
  const { handle, profileData } = useProfileAccount(username);
  const target = movedProfileHref(username, handle, profileData?.movedTo);
  return target ? <Redirect href={target} /> : null;
}

const UsernameLayout = () => {
  const { username } = useLocalSearchParams<{ username: string }>();

  if (typeof username !== 'string' || !username.startsWith('@')) {
    return toElement(NotFoundScreen());
  }

  return (
    <>
      {username.slice(1).includes('@') ? <ProfileMoveRedirect username={username} /> : null}
      <Slot />
    </>
  );
};

export default UsernameLayout;
