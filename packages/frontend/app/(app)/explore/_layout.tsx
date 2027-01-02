import { Platform } from 'react-native';
import { ExploreTabs } from '@/components/explore/ExploreTabs';
import { Screen } from '@oxy.so/bloom/screen';
import { useTranslation } from 'react-i18next';
import type { PropsWithChildren } from 'react';
import { useRouter } from '@/lib/navigation/router';
import { SectionSlot } from '@/lib/navigation/SectionSlot';
import { Button } from '@oxy.so/bloom/button';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { RiSearchLine } from '@oxy.so/bloom/icons/RiSearchLine';
import { SEO } from '@/components/SEO';

// Each child owns its scrollable list. Only the shared top bar is pinned.
export default function ExploreLayout() {
  return <SectionSlot frame={ExploreFrame} />;
}

function ExploreFrame({ children }: PropsWithChildren) {
  const router = useRouter();
  const { t } = useTranslation();
  return (
    <Screen
      scroll="auto"
      header={
        <PageHeader
          title={t('explore.title')}
          presentation="bar"
          border="none"
          testID="explore-page-header"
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
      {Platform.OS === 'web' ? <ExploreTabs /> : null}
      {children}
    </Screen>
  );
}
