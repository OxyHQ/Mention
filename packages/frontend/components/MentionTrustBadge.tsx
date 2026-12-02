import { useState } from 'react';
import { Pressable } from 'react-native';
import { useTranslation } from 'react-i18next';
import { RiVerifiedBadgeFill } from '@oxy.so/bloom/icons/RiVerifiedBadgeFill';
import { useTheme } from '@oxy.so/bloom/theme';
import { Tooltip, TooltipContent, TooltipTrigger } from '@oxy.so/bloom/tooltip';
import { TrustBadge, type TrustBadgeProps } from '@oxy.so/bloom/trust-badge';
import { useReputationCheck } from '@/hooks/useReputationCheck';

const sizes = { xs: 14, sm: 16, md: 18, lg: 22 } as const;

type Props = TrustBadgeProps & { accountId?: string };

export function MentionTrustBadge({ accountId, ...badge }: Props) {
  return accountId && badge.score === 100 ? (
    <VerifiedCheck accountId={accountId} {...badge} />
  ) : (
    <TrustBadge {...badge} />
  );
}

function VerifiedCheck({ accountId, ...badge }: TrustBadgeProps & { accountId: string }) {
  const { data, isError } = useReputationCheck(accountId);
  return data?.gold && !isError ? <GoldCheck {...badge} /> : <TrustBadge {...badge} />;
}

export function GoldCheck({ size = 'md', style }: Pick<TrustBadgeProps, 'size' | 'style'>) {
  const { t } = useTranslation();
  const { isDark } = useTheme();
  const [visible, setVisible] = useState(false);
  const label = t('profile.reputationCheck.plusLabel');
  const side = sizes[size];
  return (
    <Tooltip visible={visible} onVisibleChange={setVisible} delay={0}>
      <TooltipTrigger>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          style={style}
          onHoverIn={() => setVisible(true)}
          onHoverOut={() => setVisible(false)}
          onPress={(event) => {
            event.stopPropagation();
            setVisible(true);
          }}
        >
          <RiVerifiedBadgeFill width={side} height={side} fill={isDark ? '#e5b544' : '#9b6b00'} />
        </Pressable>
      </TooltipTrigger>
      <TooltipContent label={label}>{label}</TooltipContent>
    </Tooltip>
  );
}
