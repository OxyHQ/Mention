import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import { DropdownMenuItem } from '@oxy.so/bloom/dropdown-menu';
import { RiHand } from '@oxy.so/bloom/icons/RiHand';
import { useTheme } from '@oxy.so/bloom/theme';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import { useAccountEntry } from '@/components/auth/useAccountEntry';
import type { ProfileData } from '@/hooks/useProfileData';
import { ProfileMoreMenu } from './ProfileMoreMenu.bloom';
import { usePoke } from './hooks/usePoke';

export function PersonProfileMoreMenu({
  profileData,
  viewerOperatesAccount,
  children,
}: {
  profileData: ProfileData;
  viewerOperatesAccount: boolean;
  children: ReactElement;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { isAuthenticated, canUsePrivateApi } = useAuth();
  const { signInAccount } = useAccountEntry();
  const canPoke = !profileData.isFederated;
  // The menu content unmounts on close. Keep the toggle with the trigger so
  // closing the menu during activation cannot cancel the pending status read.
  const { poked, loading, toggle } = usePoke(profileData.id, !canPoke || !canUsePrivateApi);

  return toElement(
    ProfileMoreMenu({
      children: Embed(children),
      profileData,
      viewerOperatesAccount,
      leadingItems: canPoke
        ? Embed(
            <DropdownMenuItem
              leading={<RiHand width={22} height={22} fill={colors.text} />}
              disabled={loading || (isAuthenticated && !canUsePrivateApi)}
              onPress={canUsePrivateApi ? toggle : signInAccount}
            >
              {poked
                ? t('poke.undoAction', { defaultValue: 'Unpoke' })
                : t('poke.action', { defaultValue: 'Poke' })}
            </DropdownMenuItem>,
          )
        : undefined,
    }),
  );
}
