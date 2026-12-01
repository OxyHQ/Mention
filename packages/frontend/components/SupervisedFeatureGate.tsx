import { DetailSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import { useSupervisionState } from '@/hooks/useSupervisionState';
import { toElement } from '@oxy.so/bloom-language/core';

/** Unreviewed product surfaces are unavailable, not a request to weaken protection. */
export function SupervisedFeatureGate({
  children,
  allowSupervised = false,
}: {
  children: ReactNode;
  /** Only for a reviewed surface; this never replaces the live server decision. */
  allowSupervised?: boolean;
}) {
  const { t } = useTranslation();
  const state = useSupervisionState();
  if (state.isError)
    return toElement(
      EmptyState({
        error: {
          title: t('safety.checkFailed'),
          message: t('safety.retryDescription'),
          onRetry: async () => {
            await state.refresh();
          },
        },
      }),
    );
  if (!state.ready) return toElement(DetailSkeleton());
  if (state.supervised && !allowSupervised)
    return toElement(
      EmptyState({
        illustration: 'privacy',
        title: t('safety.unavailableTitle'),
        subtitle: t('safety.unavailableDescription'),
      }),
    );
  return children;
}
