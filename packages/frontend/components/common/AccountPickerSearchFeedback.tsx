import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import { ListSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

export function AccountPickerSearchFeedback({
  search,
  loading,
  failed,
  retry,
  emptyTitle,
}: {
  search: string;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  emptyTitle?: string;
}) {
  const { t } = useTranslation();

  if (!search.trim()) return null;
  if (loading) return toElement(ListSkeleton({ count: 2 }));
  if (failed) {
    return toElement(
      EmptyState({
        compact: true,
        illustration: 'unavailable',
        title: t('search.error.title'),
        subtitle: t('emptyStates.tryAgain'),
        action: { label: t('common.retry'), onPress: retry },
      }),
    );
  }

  return toElement(
    EmptyState({
      compact: true,
      illustration: 'search',
      title: emptyTitle ?? t('settings.privacy.noUsersFound'),
      subtitle: t('emptyStates.accountsSearch'),
    }),
  );
}
