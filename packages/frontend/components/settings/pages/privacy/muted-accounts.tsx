import { SignInEmptyState } from '@/components/common/SignInEmptyState';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from '@oxy.so/bloom/toast';
import { getNormalizedUserHandle, type User } from '@oxy.so/core';
import { useAuth } from '@oxy.so/services/ui/client';
import { EmptyState } from '@/components/common/EmptyState';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { muteService } from '@/services/muteService';

import { Button as LButton, Embed, Text, VStack, toElement } from '@oxy.so/bloom-language';
import { Admonition as LAdmonition, GroupedSection as LGroupedSection, GroupedSectionItem as LGroupedSectionItem } from '@oxy.so/bloom-language/containers';
import { SettingsSection as LSettingsSection } from '@oxy.so/bloom-language/settings';

interface MutedAccount {
  id: string;
  /** Absent when Oxy no longer resolves the account; it can still be unmuted. */
  user?: User;
}

/** The accounts this reader has muted, and the way back. */
export default function MutedAccountsScreen() {
  const { t } = useTranslation();
  const { isAuthenticated, user, canUsePrivateApi, oxyServices } = useAuth();
  const queryClient = useQueryClient();

  const queryKey = viewerQueryKeys.mutedAccounts(user?.id);
  const {
    data: muted = [],
    isLoading,
    isError,
    refetch,
  } = useQuery<MutedAccount[]>({
    queryKey,
    queryFn: async () => {
      const mutes = await muteService.getMutedUsers();
      const ids = mutes.map((mute) => mute.mutedId);
      if (ids.length === 0) return [];
      const users = await oxyServices.users.getMany(ids);
      const byId = new Map(users.map((entry) => [entry.id, entry]));
      return ids.map((id) => ({ id, user: byId.get(id) }));
    },
    enabled: canUsePrivateApi,
    // A mute made from a post or a profile must show the next time this opens.
    refetchOnMount: 'always',
  });

  const unmute = useMutation<void, Error, string>({
    mutationFn: async (id) => {
      if (!(await muteService.unmuteUser(id, user?.id))) throw new Error('Unmute failed');
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
      toast(t('settings.privacy.mutedAccounts.unmuted'), { type: 'success' });
    },
    onError: () => {
      toast(t('settings.privacy.mutedAccounts.unmuteFailed'), { type: 'error' });
    },
  });

  if (!isAuthenticated) {
    return toElement(VStack(Embed(<SignInEmptyState
      label={t('settings.privacy.mutedAccounts.signInRequired')}
      description={t('settings.privacy.mutedAccounts.description')}
    />)).spacing('lg'));
  }

  const loadFailed = t('settings.privacy.mutedAccounts.loadFailed');

  return toElement(VStack(LAdmonition(Text(t('settings.privacy.mutedAccounts.description'))).style('info'), LSettingsSection(t('settings.privacy.mutedAccounts.title'), LGroupedSection(Embed(isLoading ? (
    <ListSkeleton />
  ) : isError ? (
    toElement(VStack(Embed(<EmptyState
      title={loadFailed}
      error={{
        title: loadFailed,
        message: t('common.tryAgain', { defaultValue: 'Try again' }),
        onRetry: async () => {
          await refetch();
        },
      }}
    />)).padding('vertical', 'lg'))
  ) : muted.length === 0 ? (
    toElement(VStack(Embed(<EmptyState
      title={t('settings.privacy.mutedAccounts.empty')}
      illustration="privacy"
    />)).padding('vertical', 'lg'))
  ) : (
    muted.map((entry) => {
      const handle = entry.user ? getNormalizedUserHandle(entry.user) : undefined;
      const name =
        entry.user?.name?.displayName ?? t('settings.privacy.mutedAccounts.unknown');
      return toElement(LGroupedSectionItem(name).wrapControl().description(handle ? `@${handle}` : undefined).trailing(LButton(Text(t('settings.privacy.mutedAccounts.unmute'))).size('sm').style('subtle').tint('neutral').disabled(unmute.isPending).onPress(() => unmute.mutate(entry.id)).label(`${t('settings.privacy.mutedAccounts.unmute')} ${name}`)), entry.id);
    })
  ))))).spacing('lg'));
}
