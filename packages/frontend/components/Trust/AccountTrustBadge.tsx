import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { TrustBadge } from '@oxy.so/bloom/trust-badge';
import { useEthosCheck } from '@/hooks/useEthosCheck';
import { asTrustScore } from '@/utils/trustScore';
import { showTrustInfo } from './TrustInfoDialog';

interface AccountTrustBadgeProps {
  score?: number;
  accountId?: string;
  size?: number;
  interactive?: boolean;
}

type SealProps = Pick<ComponentProps<typeof TrustBadge>, 'score' | 'size' | 'onPress'>;

function Seal({ gold, ...props }: SealProps & { gold?: boolean }) {
  const { t } = useTranslation();
  return (
    <TrustBadge
      {...props}
      variant={gold ? 'gold' : 'standard'}
      accessibilityLabel={
        gold
          ? t('profile.ethosCheck.plusLabel')
          : t('trust.explainer.thisAccount', { score: props.score })
      }
    />
  );
}

// Only full-score local accounts can qualify. A shared query keeps one read
// per account, regardless of how many posts by that person are on screen.
function EligibleSeal({ accountId, ...props }: SealProps & { accountId: string }) {
  const { data, isError } = useEthosCheck(accountId);
  return <Seal {...props} gold={!isError && data?.enabled && data.gold} />;
}

export function AccountTrustBadge({
  score,
  accountId,
  size = 18,
  interactive = true,
}: AccountTrustBadgeProps) {
  const value = asTrustScore(score);
  if (!value) return null;
  const props: SealProps = {
    score: value,
    size: size <= 14 ? 'xs' : size <= 16 ? 'sm' : size <= 19 ? 'md' : 'lg',
    onPress: interactive ? () => showTrustInfo({ score: value }) : undefined,
  };
  return value === 100 && accountId ? (
    <EligibleSeal {...props} accountId={accountId} />
  ) : (
    <Seal {...props} />
  );
}
