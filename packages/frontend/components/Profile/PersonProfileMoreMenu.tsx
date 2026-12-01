import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import { DropdownMenuItem } from '@oxy.so/bloom/dropdown-menu';
import { RiHand } from '@oxy.so/bloom/icons/RiHand';
import { useTheme } from '@oxy.so/bloom/theme';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import { useAccountEntry } from '@/components/auth/useAccountEntry';
import type { ProfileData } from '@/hooks/useProfileData';
import type { Href } from '@/lib/navigation/router';
import { federationInfoOf } from '@/utils/federationInfo';
import { openExternalLink } from '@/utils/openExternalLink';
import { ProfileMoreMenu } from './ProfileMoreMenu.bloom';
import { usePoke } from './hooks/usePoke';

export function PersonProfileMoreMenu({
  profileData,
  isOwnProfile,
  viewerOperatesAccount,
  shareUrl,
  aboutHref,
  onShare,
  children,
}: {
  profileData: ProfileData;
  isOwnProfile: boolean;
  viewerOperatesAccount: boolean;
  shareUrl: string;
  aboutHref: Href;
  onShare: () => void;
  children: ReactElement;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { isAuthenticated, canUsePrivateApi } = useAuth();
  const { signInAccount } = useAccountEntry();
  const canPoke = !isOwnProfile && !profileData.isFederated;
  // The menu content unmounts on close. Keep the toggle with the trigger so
  // closing the menu during activation cannot cancel the pending status read.
  const { poked, loading, toggle } = usePoke(profileData.id, !canPoke || !canUsePrivateApi);

  const homeInstance = parseHomeInstance(federationInfoOf(profileData)?.originalProfileUrl ?? null);
  const leadingItem = canPoke ? (
    <DropdownMenuItem
      leading={<RiHand width={22} height={22} fill={colors.text} />}
      disabled={loading || (isAuthenticated && !canUsePrivateApi)}
      onPress={canUsePrivateApi ? toggle : signInAccount}
    >
      {poked ? t('poke.undoAction') : t('poke.action')}
    </DropdownMenuItem>
  ) : homeInstance ? (
    <DropdownMenuItem onPress={() => openExternalLink(homeInstance.href)}>
      {t('profile.actions.openOnInstance', { domain: homeInstance.hostname.replace(/^www\./, '') })}
    </DropdownMenuItem>
  ) : undefined;

  return toElement(
    ProfileMoreMenu({
      children: Embed(children),
      profileData,
      viewerOperatesAccount,
      showAccountActions: !isOwnProfile,
      onShare,
      shareUrl,
      aboutHref,
      leadingItems: leadingItem ? Embed(leadingItem) : undefined,
    }),
  );
}

function parseHomeInstance(profileUrl: string | null): URL | undefined {
  if (!profileUrl) return undefined;
  try {
    const url = new URL(profileUrl);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined;
  } catch {
    return undefined;
  }
}
