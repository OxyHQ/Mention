import { Text, View } from 'react-native';
import { MiniPlayer } from '@oxy.so/bloom/audio-player';
import { useTranslation } from 'react-i18next';
import { LevelBars } from '@/components/rooms/LevelBars';
import { useRadioPlayback } from '@/hooks/useRadioPlayback';
import type { RoomRadio } from '@/lib/syraApi';

/**
 * Plays an official station's stream straight from the station, in the listener's
 * own app: nothing is proxied, recorded, re-encoded or cached, nothing is stripped
 * from it, and no sign-in is needed. `radio.streamUrl` is only there for a station
 * that plays this way.
 */
export function RadioPlayer({ radio }: { radio: RoomRadio }) {
  const { t } = useTranslation();
  const { isPlaying, isLoading, toggle, failed } = useRadioPlayback(radio.streamUrl);
  if (!radio.streamUrl) return null;

  return (
    <View className="mx-4 mt-4" testID="radio-player">
      <View className="flex-row items-center gap-3">
        <View className="flex-1">
          <MiniPlayer
            layout="inline"
            title={radio.stationName}
            subtitle={t('agora.radio.live')}
            playing={isPlaying}
            loading={isLoading}
            onPlayPause={toggle}
            playLabel={t('agora.radio.play', { station: radio.stationName })}
            pauseLabel={t('agora.radio.stop', { station: radio.stationName })}
          />
        </View>
        {/* Bars move only while the station's audio is actually playing. */}
        <LevelBars testID="radio-level" active={isPlaying} />
      </View>
      {failed ? (
        <Text className="mt-2 text-sm text-destructive" accessibilityRole="alert">
          {t('agora.radio.playError')}
        </Text>
      ) : null}
    </View>
  );
}
