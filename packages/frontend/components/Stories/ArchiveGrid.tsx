import { useMemo } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import { MAX_STORY_HIGHLIGHT_ITEMS, type HydratedStory } from '@mention/shared-types/story';
import { Button } from '@oxy.so/bloom/button';
import { RiCheckLine } from '@oxy.so/bloom/icons/RiCheckLine';
import { VirtualList } from '@oxy.so/bloom/list';
import { Loading } from '@oxy.so/bloom/loading';
import { formatGregorian, useBloomLocale } from '@oxy.so/bloom/locale';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { EmptyState } from '@/components/common/EmptyState';
import { uniqueStories, type useStoryArchive } from './highlightService';
import { storyContent } from './tray';

const date = { day: 'numeric', month: 'short', year: 'numeric' } as const;
const keyExtractor = (item: HydratedStory) => item.id;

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

export type PickerProps = {
  onSelect: (item: HydratedStory) => void;
  selected?: HydratedStory[];
  initial?: HydratedStory[];
};

export function ArchiveGrid({
  query,
  onSelect,
  selected,
  initial,
}: PickerProps & { query: ReturnType<typeof useStoryArchive> }) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  // Keep previously chosen stories reachable even when they predate page 1.
  const items = useMemo(
    () =>
      initial?.length ? uniqueStories([...(query.data ?? []), ...initial]) : (query.data ?? []),
    [initial, query.data],
  );
  const chosen = new Set(selected?.map((story) => story.id));
  const next = () => {
    if (query.hasNextPage && !query.isFetching) void query.fetchNextPage({ cancelRefetch: false });
  };
  const retry = async () => {
    if (query.isFetchNextPageError) next();
    else await query.refetch();
  };
  const renderItem = ({ item }: { item: HydratedStory }) => {
    const checked = chosen.has(item.id);
    const disabled = !checked && chosen.size >= MAX_STORY_HIGHLIGHT_ITEMS;
    const day = formatGregorian(new Date(item.createdAt), locale, date) || t('stories.story');
    return (
      <Pressable
        testID={`archive-story-${item.id}`}
        accessibilityRole={selected ? 'checkbox' : 'button'}
        accessibilityState={selected ? { checked, disabled } : undefined}
        accessibilityLabel={`${t('stories.story')}, ${day}`}
        disabled={disabled}
        onPress={() => onSelect(item)}
        style={[styles.tile, selected && styles.column, disabled && { opacity: 0.45 }]}
      >
        <StoryThumbnail item={item} />
        <Text numberOfLines={1} style={styles.date}>
          {day}
        </Text>
        {selected && (
          <View
            className={`absolute end-2 top-2 h-6 w-6 rounded-full border-2 border-white items-center justify-center ${checked ? 'bg-primary' : 'bg-black/25'}`}
          >
            {checked && <RiCheckLine width={18} height={18} fill="white" />}
          </View>
        )}
      </Pressable>
    );
  };
  const empty = query.isPending ? (
    <Skeleton.Region
      label={t('stories.loading')}
      style={{ flexDirection: 'row', flexWrap: 'wrap' }}
    >
      {[1, 2, 3, 4, 5, 6].map((n) => (
        <Skeleton.Box key={n} width="33.33%" style={{ aspectRatio: 9 / 16 }} />
      ))}
    </Skeleton.Region>
  ) : query.isError ? (
    <EmptyState
      error={{ title: t('common.error'), message: t('stories.actionFailed'), onRetry: retry }}
    />
  ) : (
    <EmptyState
      title={t('stories.highlight.archiveEmpty')}
      subtitle={t('stories.highlight.archiveEmptyDesc')}
    />
  );
  const props = {
    data: items,
    renderItem,
    keyExtractor,
    numColumns: 3,
    onEndReached: query.hasNextPage && !query.isError ? next : undefined,
    onEndReachedThreshold: 0.6,
    ListEmptyComponent: empty,
    ListFooterComponent: query.isFetchingNextPage ? (
      <Loading accessibilityLabel={t('stories.loading')} />
    ) : query.isError && items.length ? (
      <Button onPress={retry}>{t('common.retry')}</Button>
    ) : undefined,
  };
  // The sheet owns a bounded scroller. The route participates in Bloom's
  // document/panel viewport and its header insets.
  return selected ? (
    <FlatList {...props} extraData={selected} />
  ) : (
    <VirtualList
      {...props}
      screen={{}}
      estimatedItemSize={230}
      onRefresh={retry}
      refreshing={query.isRefetching}
    />
  );
}

const styles = StyleSheet.create({
  tile: { padding: 2, width: '100%' },
  column: { width: '33.3333%' },
  frame: {
    aspectRatio: 9 / 16,
    width: '100%',
    justifyContent: 'center',
    padding: 6,
    overflow: 'hidden',
    borderRadius: 8,
  },
  words: { color: 'white', textAlign: 'center', fontSize: 14, fontWeight: '600' },
  date: {
    position: 'absolute',
    bottom: 9,
    start: 9,
    maxWidth: '90%',
    borderRadius: 6,
    overflow: 'hidden',
    paddingVertical: 2,
    paddingHorizontal: 6,
    fontSize: 11,
    color: 'white',
    backgroundColor: 'rgba(0,0,0,0.64)',
  },
});
