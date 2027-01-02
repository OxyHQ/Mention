import { useMemo } from 'react';
import Feed from '@/components/Feed/Feed';
import { useReselectReloadKey } from '@/hooks/useReselectReloadKey';
import { TrendsWidget } from '@/components/widgets/TrendsWidget';
import { exploreListTabs } from './ExploreTabs';

export function ExploreFeed({ type }: { type: 'explore' | 'media' }) {
  const header = useMemo(
    () => (
      <>
        {exploreListTabs}
        <TrendsWidget variant="inline" />
      </>
    ),
    [],
  );
  const reloadKey = useReselectReloadKey();
  return <Feed type={type} listHeaderComponent={header} reloadKey={reloadKey} />;
}
