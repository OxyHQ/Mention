import { lazy, Suspense, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Loading } from '@oxy.so/bloom/loading';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen } from '@oxy.so/bloom/screen';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { isSharedPostId } from '@/lib/legacyPostLinks';
import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';

const EngagementList = lazy(() => import('./EngagementList'));

/** Both actor lists require a session. The endpoint checks visibility for this reader. */
export default function EngagementScreen({ type }: { type: 'likes' | 'reposts' }) {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams();
  const { user, isAuthResolved, canUsePrivateApi, isPrivateApiPending, oxyServices } = useAuth();
  const viewer = useSyncExternalStore(subscribeAccount, currentAccountId, () => null);
  const epoch = useSyncExternalStore(
    subscribeAccount,
    () => oxyServices.http.getSessionEpoch(),
    () => 0,
  );
  if (!isSharedPostId(id)) return <Redirect href="/" />;

  const loading = <Loading accessibilityLabel={t('common.loading')} />;
  if (!isAuthResolved || isPrivateApiPending) return loading;
  if (!canUsePrivateApi || !user?.id) {
    const title = t(type === 'likes' ? 'post.likesTitle' : 'post.repostsTitle');
    return (
      <Screen header={<PageHeader title={title} backLabel={t('common.back')} />}>
        <OxyAuthPrompt label={t('auth.signIn.title')} description={t('auth.signIn.subtitle')} />
      </Screen>
    );
  }
  if (viewer !== user.id) return loading;
  return (
    <Suspense fallback={loading}>
      <EngagementList key={JSON.stringify([viewer, epoch, id, type])} postId={id} type={type} />
    </Suspense>
  );
}
