import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { Loading } from '@oxy.so/bloom/loading';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen } from '@oxy.so/bloom/screen';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';
import { SEO } from '@/components/SEO';
import { StoryArchive } from '@/components/Stories/lazyArchive';

export default function StoryArchiveScreen() {
  const { t } = useTranslation();
  const { user, canUsePrivateApi, isAuthResolved, isPrivateApiPending } = useAuth();
  const title = t('profile.actions.storyArchive');
  const loading = <Loading accessibilityLabel={t('stories.loading')} />;
  return (
    <>
      <SEO title={title} robots="noindex,nofollow" />
      <Screen header={<PageHeader title={t('stories.archive')} backLabel={t('common.back')} />}>
        {!isAuthResolved || isPrivateApiPending ? (
          loading
        ) : !canUsePrivateApi || !user?.id ? (
          <OxyAuthPrompt label={title} description={t('stories.archiveSignIn')} />
        ) : (
          <Suspense fallback={loading}>
            <StoryArchive key={user.id} viewer={user.id} />
          </Suspense>
        )}
      </Screen>
    </>
  );
}
