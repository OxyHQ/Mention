import { Button } from '@oxy.so/bloom/button';
import { OxyVolumeMute } from '@oxy.so/bloom/icons/OxyVolumeMute';
import { RiVolumeUpLine } from '@oxy.so/bloom/icons/RiVolumeUpLine';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import VideoPlayer from '@/components/common/VideoPlayer';
import { previewMuted, useVideoMuteStore } from '@/stores/videoMuteStore';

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
  );
}

/** Keep the button beside the link so sound never opens the detail route. */
export function PreviewSoundButton() {
  const { t } = useTranslation();
  const muted = useVideoMuteStore(previewMuted);
  const setMuted = useVideoMuteStore((state) => state.setMuted);
  return (
    <View style={styles.sound}>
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
  sound: { position: 'absolute', insetInlineEnd: 10, top: 10 },
});
