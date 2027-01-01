import { memo, useCallback } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { MiniPlayer } from '@oxy.so/bloom/audio-player';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { OxyEdit } from '@oxy.so/bloom/icons/OxyEdit';
import { OxyMusic2 } from '@oxy.so/bloom/icons/OxyMusic2';
import type { ProfileSongMedia } from '@/stores/appearanceStore';
import { useProfileSongPreview } from '@/hooks/useProfileSongPreview';

interface ProfileSongProps {
  song: ProfileSongMedia;
  isOwnProfile: boolean;
  onEdit: () => void;
}

/** The profile and its editor share a single, replayable Syra preview row. */
export const ProfileSong = memo(function ProfileSong({
  song,
  isOwnProfile,
  onEdit,
}: ProfileSongProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { isPlaying, isLoading, toggle, stop } = useProfileSongPreview(song.previewUrl);
  const edit = useCallback(() => {
    stop();
    onEdit();
  }, [onEdit, stop]);

  return (
    <View className="flex-row items-center gap-2 mb-3">
      <MiniPlayer
        layout="inline"
        title={song.title}
        subtitle={song.artist}
        artwork={
          song.artworkUrl || (
            <View className="size-8 bg-muted items-center justify-center">
              <OxyMusic2 size="sm" fill={colors.textSecondary} />
            </View>
          )
        }
        playing={isPlaying}
        loading={isLoading}
        disabled={!song.previewUrl}
        playLabel={t('profile.media.song.play')}
        pauseLabel={t('profile.media.song.pause')}
        onPlayPause={toggle}
        onLongPress={isOwnProfile ? edit : undefined}
        style={{ flexShrink: 1 }}
      />
      {isOwnProfile && (
        <Button
          icon={OxyEdit}
          iconOnly
          size="sm"
          appearance="plain"
          tone="neutral"
          color={colors.textSecondary}
          onPress={edit}
          accessibilityLabel={t('profile.media.edit')}
        />
      )}
    </View>
  );
});
