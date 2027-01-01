import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/common/EmptyState';
import { usePostingAccess } from '@/hooks/useCanPost';
import { openExternalLink } from '@/utils/openExternalLink';

function appealAddress(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** The current viewer's restriction, including only the appeal link returned by Oxy. */
export function PostingRestricted() {
  const { t } = useTranslation();
  const { appealUrl } = usePostingAccess();
  const link = appealAddress(appealUrl);
  const reason = t('ethos.notice.reason.posting');
  return (
    <EmptyState
      title={t('ethos.notice.title.posting')}
      subtitle={link ? `${reason} ${t('ethos.notice.appealHint')}` : reason}
      action={
        link
          ? {
              label: t('ethos.notice.appeal'),
              onPress: () => {
                void openExternalLink(link);
              },
            }
          : undefined
      }
    />
  );
}
