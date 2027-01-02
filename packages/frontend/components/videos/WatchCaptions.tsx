import { memo } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { useWatchCues } from './useWatchCues';
import { watchCueAt } from './webVtt';

export const WatchCaptions = memo(function WatchCaptions({
  url,
  time,
}: {
  url: string;
  time: number;
}) {
  const { t } = useTranslation();
  const { cues, retry } = useWatchCues(url);
  if (cues === undefined) return null;
  if (!cues)
    return (
      <View className="max-w-full items-center">
        <Button
          accessibilityLabel={`${t('watch.films.subtitles')} · ${t('common.retry')}`}
          onPress={retry}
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
