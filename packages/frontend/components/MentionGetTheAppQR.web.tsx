import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isMentionOrigin, MENTION_OFFICIAL_PROFILE_URLS } from '@mention/shared-types/seo';
import { GetTheAppQR, getTheAppRoom, type GetTheAppAction } from '@oxy.so/bloom/get-the-app';
import { shareUrl } from '@oxy.so/bloom/hooks';
import { RiAndroidFill } from '@oxy.so/bloom/icons/RiAndroidFill';
import { RiDownloadLine } from '@oxy.so/bloom/icons/RiDownloadLine';
import { RiLinkM } from '@oxy.so/bloom/icons/RiLinkM';
import { toast } from '@oxy.so/bloom/toast';
import { webUrl } from '@/utils/webUrl';

type InstallOffer = Event & { prompt(): Promise<unknown> };

const play = MENTION_OFFICIAL_PROFILE_URLS.find((url) =>
  url.startsWith('https://play.google.com/store/apps/details?'),
);

export function MentionGetTheAppQR() {
  const { t } = useTranslation();
  const link = webUrl('/app');
  const title = t('getTheApp.title');
  const offer = useRef<InstallOffer | null>(null);
  const [installable, setInstallable] = useState(false);
  useEffect(() => {
    const receive = (event: Event) => {
      const candidate = event as InstallOffer;
      if (
        !event.isTrusted ||
        // Keep the browser's own prompt when the corner is hidden on small screens.
        !getTheAppRoom(window.innerWidth, true) ||
        typeof candidate.prompt !== 'function' ||
        window.matchMedia?.('(display-mode: standalone)').matches
      )
        return;
      event.preventDefault();
      offer.current = candidate;
      setInstallable(true);
    };
    const clear = () => {
      offer.current = null;
      setInstallable(false);
    };
    window.addEventListener('beforeinstallprompt', receive);
    window.addEventListener('appinstalled', clear);
    return () => {
      window.removeEventListener('beforeinstallprompt', receive);
      window.removeEventListener('appinstalled', clear);
      offer.current = null;
    };
  }, []);

  async function install() {
    const available = offer.current;
    if (!available) return;
    // Chromium grants a single prompt per event, within the original user activation.
    offer.current = null;
    setInstallable(false);
    try {
      await available.prompt();
    } catch {
      toast(t('getTheApp.installFailed'), { type: 'error' });
    }
  }

  async function share() {
    const outcome = await shareUrl({ title, url: link });
    if (outcome === 'copied') toast(t('videos.link_copied'), { type: 'success' });
    if (outcome === 'failed') toast(t('getTheApp.shareFailed'), { type: 'error' });
  }

  const store: GetTheAppAction | undefined =
    play && isMentionOrigin(webUrl(''))
      ? {
          id: 'android',
          label: t('getTheApp.googlePlay'),
          leadingIcon: RiAndroidFill,
          href: play,
          target: '_blank',
        }
      : undefined;
  const command: GetTheAppAction = installable
    ? {
        id: 'install',
        label: t('getTheApp.install'),
        leadingIcon: RiDownloadLine,
        onPress: install,
      }
    : {
        id: 'share',
        label: t(
          typeof navigator !== 'undefined' && typeof navigator.share === 'function'
            ? 'videos.share'
            : 'postActions.copyLink',
        ),
        leadingIcon: RiLinkM,
        onPress: share,
      };
  return (
    <GetTheAppQR
      link={link}
      title={title}
      label={t('getTheApp.scan')}
      wideOnly
      actions={store ? [store, command] : [command]}
    />
  );
}
