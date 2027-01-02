import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useVideoPlayer } from 'expo-video';
import { useAuth, useFileDownloadUrl } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { Loading } from '@oxy.so/bloom/loading';
import { Text } from '@oxy.so/bloom/typography';
import VideoPlayer from '@/components/common/VideoPlayer';
import { formatDuration } from '@/utils/formatDuration';
import { videoSourceFor } from '@/utils/videoSource';
import type { VideoAttachment } from './useVideoAttachment';
import { opensInClips } from './videoUploadDraft';

interface PreviewProps {
  video: VideoAttachment;
  disabled: boolean;
  updateFrame: (details: Pick<VideoAttachment, 'aspectRatio' | 'coverTime'>) => void;
}

/** Scrub the ordinary preview player to the frame to use. No second decoder,
 * frame extraction or alternate public URL for this unpublished file. */
function PreviewPlayer({ src, video, disabled, updateFrame }: PreviewProps & { src: string }) {
  const { t } = useTranslation();
  const player = useVideoPlayer(videoSourceFor(src));

  const chooseCover = () => {
    const { currentTime, duration } = player;
    if (disabled || !Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0)
      return;
    player.pause();
    updateFrame({ coverTime: Math.max(0, Math.min(currentTime, duration - 0.1)) });
  };

  return (
    <>
      <View className="aspect-video min-h-[160px] max-h-[300px] w-full overflow-hidden rounded-xl bg-black">
        <VideoPlayer
          src={src}
          player={player}
          style={{ width: '100%', height: '100%' }}
          autoPlay={false}
          concealed={disabled}
          onAspectRatio={(aspectRatio) => updateFrame({ aspectRatio })}
        />
      </View>
      {video.aspectRatio ? (
        <Text testID="video-upload-shelf">
          {opensInClips(video.aspectRatio) ? t('videoUpload.clips') : t('videoUpload.watch')}
        </Text>
      ) : null}
      {video.unlinked && video.aspectRatio ? (
        <View className="gap-2">
          <Button
            appearance="outline"
            disabled={disabled}
            onPress={chooseCover}
            testID="video-upload-cover"
          >
            {t('videoUpload.coverFrame')}
          </Button>
          {video.coverTime !== undefined && (
            <View className="flex-row flex-wrap items-center justify-between">
              <Text>{t('videoUpload.coverChosen', { time: formatDuration(video.coverTime) })}</Text>
              <Button
                appearance="plain"
                disabled={disabled}
                onPress={() => updateFrame({ coverTime: undefined })}
              >
                {t('videoUpload.coverAutomatic')}
              </Button>
            </View>
          )}
        </View>
      ) : null}
    </>
  );
}

export function VideoUploadPreview(props: PreviewProps) {
  const { t } = useTranslation();
  const { oxyServices } = useAuth();
  const { video } = props;
  const { url, loading } = useFileDownloadUrl(oxyServices, video.local ? undefined : video.fileId);
  const src = video.local?.uri ?? url;
  if (loading) return <Loading accessibilityLabel={t('common.loading')} />;
  if (!src) return <Text>{t('videos.unavailable')}</Text>;
  return <PreviewPlayer {...props} src={src} key={src} />;
}
