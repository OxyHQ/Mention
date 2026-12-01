import { SignInEmptyState } from '@/components/common/SignInEmptyState.bloom';
import { ProfileSkeleton } from '@/components/Profile/ProfileSkeleton.bloom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';

import { ProfileWebScreen } from '@/components/Profile/ProfileWebScreen.bloom';
import { toElement } from '@oxy.so/bloom-language/core';
import { drawScreen } from '@oxy.so/bloom-language/screen-host';

/**
 * The viewer's OWN profile, as a tab.
 *
 * A tab needs a route that does not change from one viewer to the next, and
 * `/@<handle>` is not one — a tab navigator's route set is fixed at build time,
 * while that URL only exists once somebody has signed in. So the tab is `/you`,
 * and the account it renders comes from the session rather than from a
 * `[username]` segment: it is handed down as an ordinary `username` prop, the
 * same way the `[username]` routes hand down the one they read from the URL.
 *
 * `/@<handle>` is untouched and keeps every one of its jobs: it is the URL a
 * post row links every author to, the app's catch-all for unknown single-segment
 * paths, and the route family `canonicalProfileHref` reconciles against. Your own
 * profile is therefore reachable both ways, exactly as it is on Instagram — the
 * tab, and a pushed copy when you arrive at it through a link.
 *
 * NATIVE ONLY, and the route file never says so — the bar simply does not point
 * here on web. There the profile page is split in two: the chrome (banner,
 * summary, tab strip) belongs to the `[username]` LAYOUT and only the tab's
 * content is the routed screen, so a `/you` rendering `ProfileScreen` would
 * produce a profile with no chrome at all. Web also has no tab navigator (see
 * `(tabs)/_layout.tsx`), so a static route buys it nothing either — which is why
 * `profileTabHrefForPlatform` sends web straight to `/@<handle>`, the URL the
 * sidebar has always used. This route used to answer that by rendering a
 * `<Redirect>`, and chaining a redirect onto a tab press is what broke the tab.
 */
export default function YouTab() {
  const { t } = useTranslation();
  const { user, isAuthResolved, isAuthenticated } = useAuth();

  // Cold-boot SSO restore takes seconds; deciding "signed out" before it lands
  // would flash the sign-in prompt at a viewer whose session is about to
  // return. Same rule as the anon CTA in `app/(app)/_layout.tsx`.
  if (!isAuthResolved) {
    return toElement(ProfileSkeleton());
  }

  if (!isAuthenticated || !user?.username) {
    return toElement(
      SignInEmptyState({
        illustration: 'people',
        label: t('profile.signInRequired', { defaultValue: 'Sign in to see your profile' }),
        description: t('profile.signInRequiredDesc', {
          defaultValue: 'Your posts, replies and saved items live here once you sign in.',
        }),
      }),
    );
  }

  // A Bloom Screen around it, as a `[username]` route draws one: the profile's list scrolls the
  // screen, and its overlay header, toolbar and reselect rise from ProfileScreen's root.
  return drawScreen(ProfileWebScreen({ username: user.username, isRootTab: true }));
}
