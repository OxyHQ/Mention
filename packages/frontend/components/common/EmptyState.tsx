import { memo, useCallback, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { EmptyState as BloomEmptyState, type EmptyStateAction } from '@oxy.so/bloom/empty-state';
import { RiRefreshLine } from '@oxy.so/bloom/icons/RiRefreshLine';
import {
  EMPTY_STATE_ILLUSTRATIONS,
  type EmptyStateIllustration,
} from '@/lib/emptyStateIllustrations';

export function EmptyStateArt({
  name,
  compact,
}: {
  name: EmptyStateIllustration;
  compact?: boolean;
}) {
  const size = compact ? 76 : 120;

  return (
    <Image
      aria-hidden
      alt=""
      contentFit="contain"
      source={EMPTY_STATE_ILLUSTRATIONS[name]}
      style={{ width: size, height: size }}
    />
  );
}

export interface EmptyStateProps {
  title?: string;
  subtitle?: string;
  error?: { title: string; message: string; onRetry?: () => Promise<void> };
  action?: EmptyStateAction;
  illustration?: EmptyStateIllustration;
  /** Uses smaller artwork in pickers, panels, and other constrained layouts. */
  compact?: boolean;
  footer?: ReactNode;
  containerStyle?: ViewStyle;
  testID?: string;
}

export const EmptyState = memo<EmptyStateProps>(function EmptyState({
  title,
  subtitle,
  error,
  action,
  illustration = error ? 'unavailable' : 'general',
  compact,
  footer,
  containerStyle,
  testID,
}) {
  const { t } = useTranslation();
  const [isRetrying, setIsRetrying] = useState(false);
  const onRetry = error?.onRetry;

  const handleRetry = useCallback(async () => {
    if (!onRetry || isRetrying) return;
    setIsRetrying(true);
    try {
      await onRetry();
    } finally {
      setIsRetrying(false);
    }
  }, [onRetry, isRetrying]);

  if (!error && !title && !subtitle && !action) return null;

  return (
    <BloomEmptyState
      variant={compact ? 'compact' : 'comfortable'}
      illustration={<EmptyStateArt name={illustration} compact={compact} />}
      title={error?.title ?? title}
      description={error?.message ?? subtitle}
      action={
        error
          ? onRetry
            ? {
                label: t('common.retry', { defaultValue: 'Try again' }),
                onPress: handleRetry,
                icon: RiRefreshLine,
                loading: isRetrying,
              }
            : undefined
          : action
      }
      footer={footer}
      style={containerStyle}
      testID={testID}
    />
  );
});
