import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngagementAction } from '@oxy.so/bloom/engagement-bar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@oxy.so/bloom/dropdown-menu';
import { writeClipboardText } from '@oxy.so/bloom/hooks';
import { RiLinkM } from '@oxy.so/bloom/icons/RiLinkM';
import { OxyTime } from '@oxy.so/bloom/icons/OxyTime';
import { ShareIcon } from '@oxy.so/bloom/icons/ShareIcon';
import { toast } from '@oxy.so/bloom/toast';
import { usePostQuickSend } from '@/components/Post/postQuickSend';
import { watchAddress } from '@/components/watch/watchRoutes';
import { formatDuration } from '@/utils/formatDuration';
import { shareLink } from '@/utils/shareLink';
import { webUrl } from '@/utils/webUrl';
import type { WatchClock } from './watchMedia';

interface WatchShareProps {
  postId: string;
  title: string;
  clock: WatchClock;
}

/** Freeze the timestamp at open. A deferred menu lets Bloom's native lens
 * read the same fresh rows as the web dropdown, without watching the clock. */
export function WatchShareMenu({ postId, title, clock }: WatchShareProps) {
  const { t } = useTranslation();
  const [at, setAt] = useState<number | null>(null);
  const label = t('videos.share');
  const quickSend = usePostQuickSend(postId, t('videos.sendInAllo'), clock.mediaIndex, 'watch');
  return (
    <DropdownMenu open={at !== null} onOpenChange={(open) => setAt(open ? clock.read() : null)}>
      <DropdownMenuTrigger asChild label={label}>
        <EngagementAction icon={ShareIcon} accessibilityLabel={label} quickSend={quickSend} />
      </DropdownMenuTrigger>
      {at !== null ? (
        <ShareContent at={at} title={title} url={webUrl(watchAddress(postId, clock.mediaIndex))} />
      ) : null}
    </DropdownMenu>
  );
}

function ShareContent({ at, title, url }: { at: number; title: string; url: string }) {
  const { t } = useTranslation();
  const label = t('videos.share');
  const copiedToast = t('videos.link_copied');
  const errorToast = t('videos.share_failed');
  const copy = async (link: string) => {
    try {
      await writeClipboardText(link);
      toast(copiedToast, { type: 'success' });
    } catch {
      toast(errorToast, { type: 'error' });
    }
  };
  return (
    <DropdownMenuContent label={label}>
      <DropdownMenuItem leading={<RiLinkM width={20} height={20} />} onPress={() => void copy(url)}>
        {t('postActions.copyLink')}
      </DropdownMenuItem>
      {at > 0 ? (
        <DropdownMenuItem
          leading={<OxyTime width={20} height={20} />}
          onPress={() => void copy(`${url}?t=${at}`)}
        >
          {t('watch.copyLinkAt', { time: formatDuration(at) })}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem
        leading={<ShareIcon size="sm" />}
        onPress={() => void shareLink({ title, url, copiedToast, errorToast })}
      >
        {label}
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}
