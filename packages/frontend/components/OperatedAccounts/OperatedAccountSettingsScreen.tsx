import { StorefrontSettings } from '@/components/Commerce/LazyStorefrontSettings';
import { FormSkeleton } from '@/components/loading/ContentSkeleton';
import { type ReactNode, useCallback, useMemo } from 'react';
import { Platform } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView, useScreenBack } from '@oxy.so/bloom/screen';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';
import { AccountSettings, type AccountSettingsProps } from '@oxy.so/services/screens';
import { getNormalizedUserHandle, type AccountNode } from '@oxy.so/core';

import { EmptyState } from '@/components/common/EmptyState';
import { noteIdentityChanged } from '@/lib/actorCache';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { CommunityModerationSettings } from './CommunityModerationSettings';

export interface OperatedAccountSettingsScreenProps {
  /** The account's handle, read by the route from its own segment. */
  handle: string;
}

// Only the community at this handle may provide its moderation controls.
export function OperatedAccountSettingsScreen({ handle }: OperatedAccountSettingsScreenProps) {
  const { t } = useTranslation();
  const back = useScreenBack();
  const { user, oxyServices, canUsePrivateApi, isAuthResolved, isPrivateApiPending } = useAuth();

  const copy = {
    title: t('communities.settings.title'),
    signInRequired: t('communities.signInRequired'),
    signInRequiredDesc: t('communities.signInRequiredDesc'),
    operatorOnly: t('communities.settings.operatorOnly'),
  };

  // Waits for the cold boot to settle rather than firing while the session is
  // still resolving: an anonymous answer would report "not an operator" for an
  // operator, with nothing to refetch it.
  const readsReady = handle.length > 0 && isAuthResolved && !isPrivateApiPending;

  const { data: accounts = [], isPending: accountsPending } = useQuery<AccountNode[]>({
    queryKey: viewerQueryKeys.operatedAccounts(user?.id),
    queryFn: () => oxyServices.accounts.list(),
    enabled: readsReady && canUsePrivateApi,
  });

  // Matched on the canonical handle rather than on the raw segment, so the one
  // spelling rule the rest of the app uses decides here too.
  const node = useMemo(
    () =>
      accounts.find(
        (account) =>
          account.kind === 'community' && getNormalizedUserHandle(account.account) === handle,
      ),
    [accounts, handle],
  );

  let body: ReactNode;
  if (!isAuthResolved || isPrivateApiPending) {
    body = <FormSkeleton />;
  } else if (!canUsePrivateApi) {
    body = <OxyAuthPrompt label={copy.signInRequired} description={copy.signInRequiredDesc} />;
  } else if (!readsReady || accountsPending) {
    body = <FormSkeleton />;
  } else if (!node) {
    body = <EmptyState title={copy.operatorOnly} sticker="operatorOnly" />;
  } else {
    body = <OperatedAccountSettings accountId={node.accountId} />;
  }

  if (Platform.OS === 'web') {
    return <ScreenScrollView showsVerticalScrollIndicator={false}>{body}</ScreenScrollView>;
  }

  return (
    <Screen
      scroll="content"
      header={
        <PageHeader title={copy.title} onBack={() => back?.()} backLabel={t('common.back')} />
      }
    >
      <ScreenScrollView showsVerticalScrollIndicator={false}>{body}</ScreenScrollView>
    </Screen>
  );
}

function OperatedAccountSettings({ accountId }: { accountId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const viewerId = user?.id;
  const archive = useMemo(
    () => ({
      onArchived() {
        void queryClient.invalidateQueries({
          queryKey: viewerQueryKeys.operatedAccounts(viewerId),
        });
        router.replace('/');
      },
    }),
    [queryClient, router, viewerId],
  );

  // The SDK's user cache already holds the write; `noteIdentityChanged` reaches
  // Mention's own copies — the identity overlay every post row reads, and the
  // operated-accounts list — which the SDK cannot see.
  const handleUpdated = useCallback<NonNullable<AccountSettingsProps['onUpdated']>>(
    (account, { cleared }) => noteIdentityChanged(account, { cleared }),
    [],
  );

  return (
    <AccountSettings
      accountId={accountId}
      onUpdated={handleUpdated}
      archive={archive}
      extraSections={
        <>
          <StorefrontSettings accountId={accountId} />
          <CommunityModerationSettings accountId={accountId} />
        </>
      }
    />
  );
}
