import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { RiClosedCaptioningFill } from '@oxy.so/bloom/icons/RiClosedCaptioningFill';
import { RiClosedCaptioningLine } from '@oxy.so/bloom/icons/RiClosedCaptioningLine';
import { useCaptionLanguage } from './captionPreference';
import type { WatchCaption } from './watchMedia';

/**
 * Subtitles on and off, under the player. A player narrower than 600px folds its
 * own subtitles button into the settings menu, where nobody finds it.
 */
export function WatchCaptionsToggle({ captions }: { captions?: readonly WatchCaption[] }) {
  const { t, i18n } = useTranslation();
  const [language, choose] = useCaptionLanguage();
  if (!captions?.length) return null;
  const on = captions.some((track) => track.language === language);
  const app = i18n.resolvedLanguage || i18n.language;
  const preferred = captions.find((track) => track.language === app) ?? captions[0];
  return (
    <Button
      testID="watch-captions"
      leadingIcon={on ? RiClosedCaptioningFill : RiClosedCaptioningLine}
      appearance="subtle"
      tone="neutral"
      size="sm"
      pressed={on}
      onPress={() => choose(on ? null : preferred.language)}
    >
      {t('watch.films.subtitles')}
    </Button>
  );
}
