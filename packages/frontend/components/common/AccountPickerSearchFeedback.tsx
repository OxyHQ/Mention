import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/common/EmptyState';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';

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
  if (loading) return <ListSkeleton count={2} />;
  if (failed) {
    return (
      <EmptyState
        compact
        illustration="unavailable"
        title={t('search.error.title')}
        subtitle={t('emptyStates.tryAgain')}
        action={{ label: t('common.retry'), onPress: retry }}
      />
    );
  }

  return (
    <EmptyState
      compact
      illustration="search"
      title={emptyTitle ?? t('settings.privacy.noUsersFound')}
      subtitle={t('emptyStates.accountsSearch')}
    />
  );
}
