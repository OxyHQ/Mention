import { withChoices } from '@/components/forms/formChunks';
import { lazy, Suspense, useCallback, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Loading } from '@oxy.so/bloom/loading';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen } from '@oxy.so/bloom/screen';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';
import { SEO } from '@/components/SEO';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { useLocalSearchParams } from '@/lib/navigation/router';

const AppealReview = lazy(() => withChoices(import('@/components/Moderation/AppealReview')));

export default function AppealScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id?: string | string[] }>();
  const { user, oxyServices, canUsePrivateApi, isAuthResolved, isPrivateApiPending } = useAuth();
  const viewer = useSyncExternalStore(subscribeAccount, currentAccountId, () => null);
  // A rapid A → B → A switch can be batched into one React render. The
  // session epoch changes even then, so the old reader and drafts unmount.
  const epoch = useSyncExternalStore(
    subscribeAccount,
    () => oxyServices.http.getSessionEpoch(),
    () => 0,
  );
  const isCurrent = useCallback(
    () => currentAccountId() === viewer && oxyServices.http.getSessionEpoch() === epoch,
    [viewer, oxyServices, epoch],
  );
  const title = t('moderation.appeal.title');
  const loading = <Loading accessibilityLabel={t('common.loading')} />;
  const statementId = typeof id === 'string' ? id : '';
  return (
    <>
      <SEO title={title} robots="noindex,nofollow" />
      <Screen header={<PageHeader presentation="bar" title={title} backLabel={t('common.back')} />}>
        {!isAuthResolved || isPrivateApiPending ? (
          loading
        ) : !canUsePrivateApi || !user?.id ? (
          <OxyAuthPrompt
            label={t('moderation.appeal.signInRequired')}
            description={t('moderation.appeal.signInRequiredDesc')}
          />
        ) : viewer !== user.id ? (
          loading
        ) : (
          <Suspense fallback={loading}>
            <AppealReview
              key={JSON.stringify([viewer, epoch, statementId])}
              isCurrent={isCurrent}
              id={statementId}
            />
          </Suspense>
        )}
      </Screen>
    </>
  );
}
