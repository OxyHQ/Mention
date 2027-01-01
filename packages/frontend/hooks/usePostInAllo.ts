import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useOpenInAllo } from '@/hooks/useOpenInAllo';
import { alloDirectLinks, alloShareLinks } from '@/lib/alloLinks';
import { postPermalink } from '@/utils/postPermalink';
import { webUrl } from '@/utils/webUrl';

/** Both gestures transfer the same draft. Allo owns the account check and the final send. */
export function usePostInAllo() {
  const openInAllo = useOpenInAllo();
  const { t } = useTranslation();
  return useCallback(
    (id: string, clipIndex?: number, recipient?: string) => {
      const link =
        clipIndex === undefined
          ? postPermalink(id)
          : webUrl(`/clips/${encodeURIComponent(id)}/${clipIndex}`);
      openInAllo(
        recipient ? alloDirectLinks(recipient, link) : alloShareLinks(link),
        t('postActions.allo.notInstalled', {
          defaultValue:
            'Allo is not installed. Get Allo to send this post, or continue on the web.',
        }),
      );
    },
    [openInAllo, t],
  );
}
