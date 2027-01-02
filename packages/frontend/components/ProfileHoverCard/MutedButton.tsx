import { Button } from '@oxy.so/bloom/button';
import { OxyVolumeMute } from '@oxy.so/bloom/icons/OxyVolumeMute';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth } from '@oxy.so/services/ui/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { currentAccountId } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { muteService } from '@/services/muteService';

/** Only muted accounts show the mark. Its Undo can outlive the hover card. */
export function MutedButton({ profileId, handle }: { profileId: string; handle: string }) {
  const { user, canUsePrivateApi, oxyServices } = useAuth();
  const { t } = useTranslation();
  const client = useQueryClient();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const viewer = user?.id;
  const queryKey = viewerQueryKeys.mutedAccount(viewer, profileId);
  const enabled = canUsePrivateApi && !!viewer && !!profileId && profileId !== viewer;
  const muted = useQuery({
    queryKey,
    enabled,
    queryFn: () => muteService.checkMuted(profileId),
    // The post and profile menus can both mute while the card is closed.
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
  if (!enabled || !muted.data) return null;

  async function unmute() {
    const epoch = oxyServices.http.getSessionEpoch();
    const current = () =>
      viewer === currentAccountId() && epoch === oxyServices.http.getSessionEpoch();
    if (saving.current || !current()) return;
    saving.current = true;
    setBusy(true);
    async function update(next: boolean) {
      if (!current()) return false;
      const ok = next
        ? await muteService.muteUser(profileId, viewer)
        : await muteService.unmuteUser(profileId, viewer);
      if (!current()) return false;
      if (!ok) {
        toast(t(next ? 'profile.muteFailed' : 'settings.privacy.mutedAccounts.unmuteFailed'), {
          type: 'error',
        });
        return false;
      }
      // A stale status read must not restore the mark over a successful write.
      await client.cancelQueries({ queryKey, exact: true });
      if (!current()) return false;
      client.setQueryData(queryKey, next);
      void client.invalidateQueries({
        queryKey: viewerQueryKeys.mutedAccounts(viewer),
        exact: true,
      });
      return true;
    }
    try {
      if (await update(false)) {
        let undone = false;
        toast(t('settings.privacy.mutedAccounts.unmuted'), {
          type: 'success',
          action: {
            label: t('postActions.lessLikeThisUndo'),
            onClick: async () => {
              if (undone) return;
              undone = true;
              if (await update(true))
                toast(t('profile.muted', { username: handle }), { type: 'success' });
            },
          },
        });
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <Button
      testID="profile-preview-unmute"
      iconOnly
      size="sm"
      tone="danger"
      appearance="subtle"
      accessibilityLabel={t('settings.privacy.mutedAccounts.unmute')}
      leadingIcon={OxyVolumeMute}
      onPress={unmute}
      disabled={busy}
    />
  );
}
