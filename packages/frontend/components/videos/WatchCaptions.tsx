import { memo, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { API_URL } from '@/config';
import { watchCues, watchCueAt, type WatchCue } from './webVtt';

/** Only a chosen sidecar is loaded. Never send account credentials to a media URL. */
async function loadCaptions(url: string, signal: AbortSignal, retry: boolean) {
  const target = new URL(url, API_URL);
  if (target.protocol !== 'https:' || target.username || target.password)
    throw Error('Invalid subtitle URL');
  const response = await fetch(target.toString(), {
    signal,
    credentials: 'omit',
    cache: retry ? 'reload' : 'default',
  });
  if (!response.ok) throw Error('Subtitle unavailable');
  return watchCues(await response.text());
}

export const WatchCaptions = memo(function WatchCaptions({
  url,
  time,
}: {
  url: string;
  time: number;
}) {
  const { t } = useTranslation();
  const [cues, setCues] = useState<WatchCue[] | null>([]);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void loadCaptions(url, controller.signal, attempt > 0)
      .then((rows) => {
        if (!controller.signal.aborted) setCues(rows);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCues(null);
      });
    return () => controller.abort();
  }, [url, attempt]);
  if (!cues)
    return (
      <View className="max-w-full items-center">
        <Button
          accessibilityLabel={`${t('watch.films.subtitles')} · ${t('common.retry')}`}
          onPress={() => {
            setCues([]);
            setAttempt((n) => n + 1);
          }}
        >
          {t('common.retry')}
        </Button>
      </View>
    );
  const text = watchCueAt(cues, time);
  return text ? (
    <View className="max-w-full items-center" pointerEvents="none">
      <Text
        accessibilityLiveRegion="polite"
        accessibilityLabel={text}
        adjustsFontSizeToFit
        minimumFontScale={0.8}
        numberOfLines={3}
        className="rounded-md bg-black/80 px-2 py-1 text-center text-base font-medium leading-5 text-white"
      >
        {text}
      </Text>
    </View>
  ) : null;
});
