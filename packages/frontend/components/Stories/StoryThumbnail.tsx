import { StyleSheet, Text } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import type { HydratedStory } from '@mention/shared-types/story';
import { storyContent } from './tray';

/** Never load a movie or a withheld asset for a thumbnail. */
export function StoryThumbnail({ item, small }: { item: HydratedStory; small?: boolean }) {
  const { t } = useTranslation();
  const frame = storyContent(item);
  const image =
    frame.kind === 'image' ? frame.url : frame.kind === 'video' ? frame.poster : undefined;
  const text =
    frame.kind === 'text'
      ? frame.text
      : frame.kind === 'hidden'
        ? t('stories.reveal')
        : frame.kind === 'unavailable'
          ? t('stories.notFound')
          : item.alt || t('stories.story');
  const background = item.background || '#252531';
  return (
    <LinearGradient colors={[background, item.backgroundEnd || background]} style={styles.frame}>
      {image ? (
        <Image
          source={{ uri: image }}
          cachePolicy="memory"
          contentFit="cover"
          style={StyleSheet.absoluteFill}
        />
      ) : (
        <Text numberOfLines={4} style={[styles.words, small && { fontSize: 10 }]}>
          {text}
        </Text>
      )}
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  frame: {
    aspectRatio: 9 / 16,
    width: '100%',
    justifyContent: 'center',
    padding: 6,
    overflow: 'hidden',
    borderRadius: 8,
  },
  words: { color: 'white', textAlign: 'center', fontSize: 14, fontWeight: '600' },
});
