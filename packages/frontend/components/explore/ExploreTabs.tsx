import { Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useRouter, type Href } from '@/lib/navigation/router';
import { useSectionPathname } from '@/lib/navigation/SectionSlot';
import { Tabs, TabsTrigger } from '@oxy.so/bloom/tabs';

/** Every tab, once: its id, its label key and its route. */
const TABS = [
  { id: 'all', label: 'explore.tabs.all', href: '/explore' },
  { id: 'media', label: 'explore.tabs.media', href: '/explore/media' },
  { id: 'trending', label: 'discovery.trending', href: '/explore/trending' },
  { id: 'people', label: 'discovery.whoToFollow', href: '/explore/who-to-follow' },
  { id: 'starter-packs', label: 'explore.tabs.starterPacks', href: '/explore/starter-packs' },
] as const satisfies readonly { id: string; label: string; href: Href }[];

// The web screen owns vertical scrolling across child routes. Native lists
// own it individually and put the same strip in their measured header.
export function ExploreTabs() {
  const router = useRouter();
  const pushTab = (id: string) => {
    const tab = TABS.find((candidate) => candidate.id === id);
    if (tab) router.push(tab.href);
  };
  const { t } = useTranslation();
  const pathname = useSectionPathname();
  // A page under a tab (`/explore/who-to-follow/new`) keeps that tab selected.
  const activeTab =
    TABS.find((tab) => tab.href === pathname)?.id ??
    TABS.find((tab) => tab.href !== '/explore' && pathname.startsWith(`${tab.href}/`))?.id ??
    'all';

  return (
    <Tabs
      testID="explore-tabs"
      value={activeTab}
      onValueChange={pushTab}
      pressOpenTab="reselect"
      variant="underline"
    >
      {TABS.map((tab) => (
        <TabsTrigger key={tab.id} value={tab.id} label={t(tab.label)} />
      ))}
    </Tabs>
  );
}

export const exploreListTabs = Platform.OS === 'web' ? undefined : <ExploreTabs />;
