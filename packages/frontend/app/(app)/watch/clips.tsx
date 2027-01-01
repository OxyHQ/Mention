import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { VideoSkeleton } from '@/components/loading/ContentSkeleton';
import { SEO } from '@/components/SEO';
import { webUrl } from '@/utils/webUrl';

const Clips = lazy(() =>
  import('../(tabs)/clips').then(({ ClipsReel }) => ({ default: ClipsReel })),
);

export default function WatchClipsRoute() {
  const { t } = useTranslation();
  return (
    <>
      <Suspense fallback={<VideoSkeleton />}>
        <Clips />
      </Suspense>
      <SEO
        title={t('watch.tabs.clips')}
        description={t('watch.intro.clips')}
        image={webUrl('/watch-og.png')}
        url={webUrl('/watch/clips')}
        robots="index,follow"
      />
    </>
  );
}
