import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';

import { ProfileSkeleton } from './ProfileSkeleton';

/**
 * Visitors reach /you through the compact bar, including from Clips. Give the
 * prompt its own root screen and measured scroller. Once the session resolves,
 * the native profile or the canonical web route supplies its own chrome.
 */
export function OwnProfileTab({
  children,
}: {
  children: (user: { username: string }) => ReactNode;
}) {
  const { t } = useTranslation();
  const { user, isAuthResolved, canUsePrivateApi, isPrivateApiPending } = useAuth();

  let content: ReactNode;
  if (!isAuthResolved || isPrivateApiPending) {
    content = <ProfileSkeleton />;
  } else if (!canUsePrivateApi || !user?.username) {
    content = (
      <OxyAuthPrompt
        label={t('profile.signInRequired', { defaultValue: 'Sign in to see your profile' })}
        description={t('profile.signInRequiredDesc', {
          defaultValue: 'Your posts, replies and saved items live here once you sign in.',
        })}
      />
    );
  } else {
    return children({ username: user.username });
  }

  return (
    <Screen
      scroll="auto"
      header={<PageHeader title={t('sidebar.profile')} presentation="bar" onBack={null} />}
    >
      <ScreenScrollView contentView contentContainerStyle={{ flexGrow: 1 }}>
        {content}
      </ScreenScrollView>
    </Screen>
  );
}
