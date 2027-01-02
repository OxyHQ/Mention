import { exploreListTabs } from '@/components/explore/ExploreTabs';
import { LazyNewUsersTab } from '@/components/sharedRouteScreens';

/**
 * Explore › Who to follow › New (route `/explore/who-to-follow/new`) — the
 * newest people on Oxy, in sign-up order. Not linked from the tab strip.
 */
export default function ExploreNewUsersScreen() {
  return <LazyNewUsersTab listHeaderComponent={exploreListTabs} />;
}
