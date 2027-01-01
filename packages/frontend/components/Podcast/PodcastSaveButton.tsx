import { tokens } from '@oxy.so/bloom/styles';
import { Pressable } from 'react-native';
import { useTranslation } from 'react-i18next';
import { OxyBookmarkFill } from '@oxy.so/bloom/icons/OxyBookmarkFill';
import { OxyBookmark } from '@oxy.so/bloom/icons/OxyBookmark';
import { usePodcastSave } from '@/hooks/usePodcastSave';

/**
 * The podcast card's save button: subscribes the viewer to the show in their
 * Syra library. Its own component so the subscription query only mounts where
 * a save button is actually shown.
 */
export const PodcastSaveButton = ({ podcastId }: { podcastId: string }) => {
  const { t } = useTranslation();
  const { isSaved, toggleSave } = usePodcastSave(podcastId);
  const label = isSaved
    ? t('podcast.card.unsave', { defaultValue: 'Remove from saved' })
    : t('podcast.card.save', { defaultValue: 'Save' });
  return (
    <Pressable
      onPress={toggleSave}
      hitSlop={tokens.hitSlop.md}
      accessibilityRole="button"
      accessibilityState={{ selected: isSaved }}
      accessibilityLabel={label}
      className="size-[30px] rounded-full items-center justify-center bg-white/20 active:bg-white/30"
    >
      {isSaved ? (
        <OxyBookmarkFill width={15} height={15} fill="white" />
      ) : (
        <OxyBookmark width={15} height={15} fill="white" />
      )}
    </Pressable>
  );
};
