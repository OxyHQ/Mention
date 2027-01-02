import { Button } from '@oxy.so/bloom/button';
import { OxyVolumeMute } from '@oxy.so/bloom/icons/OxyVolumeMute';
import { RiVolumeUpLine } from '@oxy.so/bloom/icons/RiVolumeUpLine';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { lazy, Suspense } from 'react';
import { previewMuted, useVideoMuteStore } from '@/stores/videoMuteStore';

// Browsing covers or using a touchscreen should never load the player chunk.
const VideoPlayer = lazy(() => import('@/components/common/VideoPlayer'));

/** The link owns navigation and the player owns the existing HLS and file fallback. */
export function CardPreview({
  source,
  poster,
  fallbackSource,
}: {
  source: string;
  poster?: string;
  fallbackSource?: string;
}) {
  return (
    <Suspense
      fallback={
        poster ? <Image source={poster} contentFit="cover" style={StyleSheet.absoluteFill} /> : null
      }
    >
      <VideoPlayer
        key={source}
        hoverPreview
        loop
        src={source}
        fallbackSrc={fallbackSource}
        poster={poster}
        contentFit="cover"
        style={StyleSheet.absoluteFill}
      />
    </Suspense>
  );
}

/** Keep the button beside the link so sound never opens the detail route. */
export function PreviewSoundButton({ atStart = false }: { atStart?: boolean }) {
  const { t } = useTranslation();
  const muted = useVideoMuteStore(previewMuted);
  const setMuted = useVideoMuteStore((state) => state.setMuted);
  return (
    <View style={atStart ? styles.start : styles.end}>
      <Button
        testID="watch-preview-sound"
        icon={muted ? OxyVolumeMute : RiVolumeUpLine}
        accessibilityLabel={t(muted ? 'videos.unmute' : 'videos.mute')}
        size="sm"
        tone="neutral"
        appearance="subtle"
        onPress={() => void setMuted(!muted)}
      />
    </View>
  );
}
const styles = StyleSheet.create({
  start: { position: 'absolute', insetInlineStart: 22, top: 14 },
  end: { position: 'absolute', insetInlineEnd: 10, top: 10 },
});
