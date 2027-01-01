import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { OxySendPlaneFill } from '@oxy.so/bloom/icons/OxySendPlaneFill';
import { useAuth } from '@oxy.so/services/ui/client';
import type { ProfileData } from '@/hooks/useProfileData';
import { useOpenInAllo } from '@/hooks/useOpenInAllo';
import { alloDirectLinks } from '@/lib/alloLinks';

interface Props {
  profile: ProfileData;
  handle: string;
  compact?: boolean;
  onNavigate?: () => void;
}

/** Only local, human accounts can receive an Allo conversation. */
export function ProfileChatButton({ profile, handle, compact, onNavigate }: Props) {
  const { t } = useTranslation();
  const { user, canUsePrivateApi, signIn } = useAuth();
  const open = useOpenInAllo();
  const links = alloDirectLinks(profile.id);
  if (
    !links ||
    profile.id === user?.id ||
    profile.isFederated ||
    profile.isAgent ||
    profile.isAutomated ||
    profile.kind === 'channel' ||
    profile.isBlocked ||
    profile.isBlockedBy ||
    (profile.type && profile.type !== 'local')
  )
    return null;
  return (
    <Button
      iconOnly
      size={compact ? 'sm' : undefined}
      leadingIcon={OxySendPlaneFill}
      accessibilityLabel={t('profile.actions.messageInAllo', { handle })}
      onPress={() => {
        onNavigate?.();
        if (!canUsePrivateApi) {
          void signIn().catch(() => {});
          return;
        }
        open(links, t('profile.allo.notInstalled', { handle }));
      }}
    />
  );
}
