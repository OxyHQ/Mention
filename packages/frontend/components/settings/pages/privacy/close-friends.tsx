import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';
import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';

const CloseFriends = lazy(() => import('@/components/Stories/CloseFriends'));

export default function CloseFriendsPage() {
  const { t } = useTranslation();
  const { user, isAuthResolved, isPrivateApiPending, canUsePrivateApi } = useAuth();
  if (!isAuthResolved || isPrivateApiPending) return <SettingsSkeleton />;
  if (!canUsePrivateApi || !user?.id) {
    return (
      <OxyAuthPrompt
        label={t('settings.privacy.signInRequired')}
        description={t('settings.privacy.closeFriendsDesc')}
      />
    );
  }
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <CloseFriends owner={user.id} />
    </Suspense>
  );
}
