import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { RiHandCoinLine } from '@oxy.so/bloom/icons/RiHandCoinLine';
import { useAuth } from '@oxy.so/services/ui/client';
import { useTipEligibility } from '@/hooks/useTipEligibility';
import { openTipSheet } from './openTipSheet';

interface Props {
  accountId: string;
  /** The profile's handle, as it is read in labels. */
  handle: string;
  displayName?: string;
  /** False for an account that is not a local, human, other person (own, remote, blocked). */
  eligible?: boolean;
}

/** The profile's Tip action: present only when the creator linked their own wallet and has tips on. */
export function ProfileTipButton({ accountId, handle, displayName, eligible = true }: Props) {
  const { t } = useTranslation();
  const { user, canUsePrivateApi, signIn } = useAuth();
  const isOther = Boolean(accountId) && accountId !== user?.id;
  const { data: tipsEnabled } = useTipEligibility(accountId, eligible && isOther);
  if (!eligible || !isOther || !tipsEnabled) return null;
  const name = displayName || `@${handle}`;
  return (
    <Button
      iconOnly
      leadingIcon={RiHandCoinLine}
      accessibilityLabel={t('tips.action.tipProfile', { name })}
      onPress={() => {
        if (!canUsePrivateApi) {
          void signIn().catch(() => {});
          return;
        }
        openTipSheet({ creatorId: accountId, creatorName: name });
      }}
    />
  );
}
