import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useOpenInAllo } from '@/hooks/useOpenInAllo';
import { alloDirectLinks, alloShareLinks } from '@/lib/alloLinks';
import { clipAddress } from '@/lib/clipsDestination';
import { watchAddress } from '@/components/watch/watchRoutes';
import { postPermalink } from '@/utils/postPermalink';
import { webUrl } from '@/utils/webUrl';

export interface SharedVideo {
  surface: 'watch' | 'clips';
  index: number;
}

/** Both gestures transfer the same draft. Allo owns the account check and the final send. */
export function usePostInAllo() {
  const openInAllo = useOpenInAllo();
  const { t } = useTranslation();
  return useCallback(
    (id: string, video?: SharedVideo, recipient?: string) => {
      const link = !video
        ? postPermalink(id)
        : webUrl(
            video.surface === 'watch'
              ? watchAddress(id, video.index)
              : clipAddress(id, video.index),
          );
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
