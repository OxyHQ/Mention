import { Screen } from '@oxy.so/bloom/screen';
import { useTranslation } from 'react-i18next';
import type { PropsWithChildren } from 'react';
import { useRouter, type Href } from '@/lib/navigation/router';
import { SectionSlot, useSectionPathname } from '@/lib/navigation/SectionSlot';
import { Tabs, TabsTrigger } from '@oxy.so/bloom/tabs';
import { Button } from '@oxy.so/bloom/button';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { RiSearchLine } from '@oxy.so/bloom/icons/RiSearchLine';
import { SEO } from '@/components/SEO';

/**
 * Explore is a routed top-tab cluster: each tab is its own URL under `/explore`
 * (deep-linkable, reload-safe, shareable). This layout owns the shared chrome —
 * the Explore title, the horizontal tab bar (real navigation, not local state),
 * the measured header insets, and the search action — and renders the
 * active child route. The active tab is derived from the section’s own
 * pathname, so a direct hit on `/explore/trending` lands with that tab selected.
 *
 * Not Bloom's `RouterTabs`: it prefetches every other tab's route on mount and
 * on each switch, which here would build the screens nobody opened.
 */

/** Every tab, once: its id, its label key and its route. */
const TABS = [
  { id: 'all', label: 'explore.tabs.all', href: '/explore' },
  { id: 'media', label: 'explore.tabs.media', href: '/explore/media' },
  { id: 'trending', label: 'discovery.trending', href: '/explore/trending' },
  { id: 'people', label: 'discovery.whoToFollow', href: '/explore/who-to-follow' },
  { id: 'starter-packs', label: 'explore.tabs.starterPacks', href: '/explore/starter-packs' },
] as const satisfies readonly { id: string; label: string; href: Href }[];

export default function ExploreLayout() {
  return <SectionSlot frame={ExploreFrame} />;
}

function ExploreFrame({ children }: PropsWithChildren) {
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
    <Screen
      scroll="auto"
      header={
        <PageHeader
          title={t('explore.title')}
          presentation="bar"
          border="none"
          testID="explore-page-header"
          tabs={
            <Tabs
              value={activeTab}
              onValueChange={pushTab}
              pressOpenTab="reselect"
              variant="underline"
            >
              {TABS.map((tab) => (
                <TabsTrigger key={tab.id} value={tab.id} label={t(tab.label)} />
              ))}
            </Tabs>
          }
          actions={
            <Button
              appearance="subtle"
              tone="neutral"
              iconOnly
              icon={RiSearchLine}
              onPress={() => router.push('/search')}
              accessibilityLabel={t('common.search')}
            />
          }
        />
      }
    >
      <SEO
        title={t('seo.explore.title')}
        description={t('seo.explore.description')}
        robots="index,follow"
      />
      {children}
    </Screen>
  );
}
