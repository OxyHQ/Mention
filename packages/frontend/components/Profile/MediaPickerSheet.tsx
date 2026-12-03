import { EmptyState } from '@/components/common/EmptyState.bloom';
import { tokens } from '@oxy.so/bloom/styles';
import { MediaGridSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import { memo, useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import { RiCloseCircleLine } from '@oxy.so/bloom/icons/RiCloseCircleLine';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { RiMic2Line } from '@oxy.so/bloom/icons/RiMic2Line';
import { RiMusic2Line } from '@oxy.so/bloom/icons/RiMusic2Line';
import { RiSearchLine } from '@oxy.so/bloom/icons/RiSearchLine';
import { Item } from '@oxy.so/bloom/item';
import { SpinnerIcon } from '@oxy.so/bloom/loading';
import { useTheme } from '@oxy.so/bloom/theme';
import { toast } from '@oxy.so/bloom/toast';
import {
  useAppearanceStore,
  type ProfileMedia,
  type UserAppearance,
} from '@/stores/appearanceStore';
import { useProfileSongPreview } from '@/hooks/useProfileSongPreview';
import { useInfiniteCatalogSearch, ResultsFooter } from '@/hooks/useInfiniteCatalogSearch';
import { createLogger } from '@oxy.so/core/logger';
import { formatDuration } from '@/utils/formatDuration';
import { SongPreviewButton } from './SongPreviewButton.bloom';
import { useImageTransition } from '@/hooks/useImageTransition';
import { toElement } from '@oxy.so/bloom-language/core';

const logger = createLogger('MediaPickerSheet');

// The public Syra preview is a fixed 30s clip; the start offset is bounded so
// the whole window stays inside the track. Mirrors the backend clamp.
const PREVIEW_WINDOW_SEC = 30;
const START_STEP_SEC = 5;

type MediaTab = 'song' | 'podcast';

interface SongSearchResult {
  syraTrackId: string;
  title: string;
  artist: string;
  artworkUrl?: string;
  durationSec?: number;
  previewAvailable: boolean;
  // The search endpoint guarantees `previewAvailable`; `previewUrl` is only
  // present when the catalog can supply a pre-save audition. The preview button
  // renders only when the URL is present — no URL means no in-picker preview.
  previewUrl?: string;
}

interface PodcastSearchResult {
  syraPodcastId: string;
  title: string;
  author?: string;
  artworkUrl?: string;
}

/** The track the owner is about to pin. Unifies a song search hit and the current song. */
interface SongSelection {
  syraTrackId: string;
  title: string;
  artist: string;
  artworkUrl?: string;
  previewUrl?: string;
  durationSec?: number;
}

/** The show the owner is about to pin. Unifies a podcast search hit and the current podcast. */
interface PodcastSelection {
  syraPodcastId: string;
  title: string;
  author?: string;
  artworkUrl?: string;
}

interface MediaPickerSheetProps {
  currentMedia: ProfileMedia | null;
  onClose: () => void;
}

function songSelectionFromMedia(media: ProfileMedia | null): SongSelection | null {
  if (!media || media.type !== 'song') {
    return null;
  }
  return {
    syraTrackId: media.syraTrackId,
    title: media.title,
    artist: media.artist,
    artworkUrl: media.artworkUrl,
    previewUrl: media.previewUrl,
    durationSec: media.durationSec,
  };
}

function podcastSelectionFromMedia(media: ProfileMedia | null): PodcastSelection | null {
  if (!media || media.type !== 'podcast') {
    return null;
  }
  return {
    syraPodcastId: media.syraPodcastId,
    title: media.title,
    author: media.author,
    artworkUrl: media.artworkUrl,
  };
}

/**
 * A single song search result row. Owns its own preview so tapping it auditions
 * the track (the module-level coordinator in `useProfileSongPreview` guarantees a
 * single preview plays at a time). Tapping the row also selects the track as the
 * save candidate.
 */
const SongResultRow = memo(function SongResultRow({
  result,
  isSelected,
  onSelect,
}: {
  result: SongSearchResult;
  isSelected: boolean;
  onSelect: (result: SongSearchResult) => void;
}) {
  const imageFade = useImageTransition(120);
  const { t } = useTranslation();
  const { colors } = useTheme();
  const preview = useProfileSongPreview(result.previewUrl);

  const handlePress = useCallback(() => {
    onSelect(result);
    preview.toggle();
  }, [onSelect, result, preview]);

  return (
    <Item
      selected={isSelected}
      onPress={handlePress}
      title={result.title}
      subtitle={result.artist}
      leading={
        result.artworkUrl ? (
          <Image
            source={{ uri: result.artworkUrl }}
            style={{ width: 40, height: 40, borderRadius: 6 }}
            contentFit="cover"
            transition={imageFade}
          />
        ) : (
          <View
            className="rounded-md bg-muted items-center justify-center"
            style={{ width: 40, height: 40 }}
          >
            <RiMusic2Line size="md" fill={colors.textSecondary} />
          </View>
        )
      }
      trailing={
        result.previewUrl
          ? toElement(
              SongPreviewButton({
                isPlaying: preview.isPlaying,
                isLoading: preview.isLoading,
                onPress: handlePress,
                size: 'sm',
                accessibilityLabel: preview.isPlaying
                  ? t('profile.media.song.pause')
                  : t('profile.media.song.play'),
              }),
            )
          : undefined
      }
    />
  );
});

/** A single podcast search result row. No preview — selecting it picks the show. */
const PodcastResultRow = memo(function PodcastResultRow({
  result,
  isSelected,
  onSelect,
}: {
  result: PodcastSearchResult;
  isSelected: boolean;
  onSelect: (result: PodcastSearchResult) => void;
}) {
  const imageFade = useImageTransition(120);
  const { colors } = useTheme();

  const handlePress = useCallback(() => {
    onSelect(result);
  }, [onSelect, result]);

  return (
    <Item
      selected={isSelected}
      onPress={handlePress}
      title={result.title}
      subtitle={result.author}
      leading={
        result.artworkUrl ? (
          <Image
            source={{ uri: result.artworkUrl }}
            style={{ width: 40, height: 40, borderRadius: 6 }}
            contentFit="cover"
            transition={imageFade}
          />
        ) : (
          <View
            className="rounded-md bg-muted items-center justify-center"
            style={{ width: 40, height: 40 }}
          >
            <RiMic2Line size="md" fill={colors.textSecondary} />
          </View>
        )
      }
    />
  );
});

/**
 * Owner media picker rendered inside Mention's shared bottom sheet. A SONG /
 * PODCAST toggle switches between two flows over the same Syra catalog proxy
 * (`profile/media/search?type=`):
 * - Song: audition a result, choose a 30s start offset, save `{type:'song'}`.
 * - Podcast: pick a show (no preview, no start), save `{type:'podcast'}`.
 * Saving either kind replaces the other (the backend stores a single field), and
 * "Remove" clears it. Mirrors `ProfileLinkChips`' sheet shell + debounced search.
 */
export const MediaPickerSheet = memo(function MediaPickerSheet({
  currentMedia,
  onClose,
}: MediaPickerSheetProps) {
  const imageFade = useImageTransition(120);
  const { t } = useTranslation();
  const { colors } = useTheme();
  const updateMySettings = useAppearanceStore((state) => state.updateMySettings);

  const [tab, setTab] = useState<MediaTab>(() => currentMedia?.type ?? 'song');
  const [query, setQuery] = useState('');
  const [selectedSong, setSelectedSong] = useState<SongSelection | null>(() =>
    songSelectionFromMedia(currentMedia),
  );
  const [startSec, setStartSec] = useState<number>(() =>
    currentMedia?.type === 'song' ? currentMedia.startSec : 0,
  );
  const [selectedPodcast, setSelectedPodcast] = useState<PodcastSelection | null>(() =>
    podcastSelectionFromMedia(currentMedia),
  );
  const [saving, setSaving] = useState(false);

  const switchTab = useCallback((next: MediaTab) => {
    // Each tab searches a different catalog type, so clear the query when
    // switching. Per-tab selections persist so toggling back keeps the pick.
    setTab(next);
    setQuery('');
  }, []);

  // One paginated, debounced search per facet. Each hook only sees the shared
  // input while its tab is active (`tab === '…' ? query : ''`); an inactive
  // facet therefore keeps an empty debounced query, so toggling tabs never
  // flashes the other tab's results or fires a stale fetch before the debounce
  // catches up to the just-cleared input.
  const songSearch = useInfiniteCatalogSearch<SongSearchResult>(
    'song',
    tab === 'song' ? query : '',
    { enabled: tab === 'song' },
  );
  const podcastSearch = useInfiniteCatalogSearch<PodcastSearchResult>(
    'podcast',
    tab === 'podcast' ? query : '',
    { enabled: tab === 'podcast' },
  );

  const maxStartSec = useMemo(
    () => Math.max(0, Math.floor(selectedSong?.durationSec ?? 0) - PREVIEW_WINDOW_SEC),
    [selectedSong?.durationSec],
  );

  const handleSelectSong = useCallback((result: SongSearchResult) => {
    setSelectedSong({
      syraTrackId: result.syraTrackId,
      title: result.title,
      artist: result.artist,
      artworkUrl: result.artworkUrl,
      previewUrl: result.previewUrl,
      durationSec: result.durationSec,
    });
    setStartSec(0);
  }, []);

  const handleSelectPodcast = useCallback((result: PodcastSearchResult) => {
    setSelectedPodcast({
      syraPodcastId: result.syraPodcastId,
      title: result.title,
      author: result.author,
      artworkUrl: result.artworkUrl,
    });
  }, []);

  const decrementStart = useCallback(() => {
    setStartSec((prev) => Math.max(0, prev - START_STEP_SEC));
  }, []);

  const incrementStart = useCallback(() => {
    setStartSec((prev) => Math.min(maxStartSec, prev + START_STEP_SEC));
  }, [maxStartSec]);

  const finishSave = useCallback(
    (updated: UserAppearance | null) => {
      if (updated) {
        toast(t('profile.media.saved'), { type: 'success' });
        onClose();
        return;
      }
      const message = useAppearanceStore.getState().error;
      logger.error('Failed to save profile media', message);
      toast(message || t('profile.media.saveError'), { type: 'error' });
    },
    [t, onClose],
  );

  const handleSaveSong = useCallback(async () => {
    if (!selectedSong || saving) {
      return;
    }
    setSaving(true);
    const updated = await updateMySettings({
      profileMedia: { type: 'song', syraTrackId: selectedSong.syraTrackId, startSec },
    });
    setSaving(false);
    finishSave(updated);
  }, [selectedSong, saving, startSec, updateMySettings, finishSave]);

  const handleSavePodcast = useCallback(async () => {
    if (!selectedPodcast || saving) {
      return;
    }
    setSaving(true);
    const updated = await updateMySettings({
      profileMedia: { type: 'podcast', syraPodcastId: selectedPodcast.syraPodcastId },
    });
    setSaving(false);
    finishSave(updated);
  }, [selectedPodcast, saving, updateMySettings, finishSave]);

  const handleRemove = useCallback(async () => {
    if (saving) {
      return;
    }
    setSaving(true);
    const updated = await updateMySettings({ profileMedia: null });
    setSaving(false);
    if (updated) {
      toast(t('profile.media.removed'), { type: 'success' });
      onClose();
    } else {
      const message = useAppearanceStore.getState().error;
      logger.error('Failed to remove profile media', message);
      toast(message || t('profile.media.saveError'), { type: 'error' });
    }
  }, [saving, updateMySettings, t, onClose]);

  const isSongTab = tab === 'song';
  const activeSearch = isSongTab ? songSearch : podcastSearch;

  return (
    <View className="bg-background px-4 pt-3 pb-2">
      <Text className="text-foreground text-lg font-bold mb-3">{t('profile.media.title')}</Text>

      {/* SONG / PODCAST toggle */}
      <View className="flex-row p-1 rounded-full bg-muted mb-3">
        <Pressable
          onPress={() => switchTab('song')}
          accessibilityRole="button"
          accessibilityState={{ selected: isSongTab }}
          accessibilityLabel={t('profile.media.tabSong')}
          className="flex-1 py-2 rounded-full items-center justify-center"
          style={{ backgroundColor: isSongTab ? colors.background : 'transparent' }}
        >
          <Text
            className="text-[14px] font-semibold"
            style={{ color: isSongTab ? colors.text : colors.textSecondary }}
          >
            {t('profile.media.tabSong')}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => switchTab('podcast')}
          accessibilityRole="button"
          accessibilityState={{ selected: !isSongTab }}
          accessibilityLabel={t('profile.media.tabPodcast')}
          className="flex-1 py-2 rounded-full items-center justify-center"
          style={{ backgroundColor: !isSongTab ? colors.background : 'transparent' }}
        >
          <Text
            className="text-[14px] font-semibold"
            style={{ color: !isSongTab ? colors.text : colors.textSecondary }}
          >
            {t('profile.media.tabPodcast')}
          </Text>
        </Pressable>
      </View>

      {/* Search input — mirrors GifPickerSheet's styled search row. */}
      <View className="flex-row items-center px-3 py-2.5 rounded-xl bg-muted gap-2.5">
        <RiSearchLine size="sm" fill={colors.textSecondary} />
        <TextInput
          className="flex-1 text-[15px] text-foreground"
          placeholder={
            isSongTab
              ? t('profile.media.song.searchPlaceholder')
              : t('profile.media.podcast.searchPlaceholder')
          }
          placeholderTextColor={colors.textTertiary}
          value={query}
          onChangeText={setQuery}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />
        {query.length > 0 && (
          <Pressable
            onPress={() => setQuery('')}
            accessibilityRole="button"
            accessibilityLabel={t('profile.media.clearSearch')}
            hitSlop={tokens.hitSlop.md}
          >
            <RiCloseCircleLine size="sm" fill={colors.textSecondary} />
          </Pressable>
        )}
      </View>

      {/* Results */}
      <View className="mt-2 min-h-[120px]">
        {activeSearch.isLoading ? (
          toElement(MediaGridSkeleton())
        ) : activeSearch.isError ? (
          toElement(
            EmptyState({
              compact: true,
              illustration: 'unavailable',
              title: t(
                isSongTab ? 'profile.media.song.searchError' : 'profile.media.podcast.searchError',
              ),
            }),
          )
        ) : !activeSearch.hasQuery ? (
          toElement(
            EmptyState({
              compact: true,
              illustration: 'media',
              title: t(
                isSongTab ? 'profile.media.song.searchHint' : 'profile.media.podcast.searchHint',
              ),
            }),
          )
        ) : isSongTab ? (
          songSearch.results.length === 0 ? (
            toElement(
              EmptyState({
                compact: true,
                illustration: 'media',
                title: t('profile.media.song.empty'),
              }),
            )
          ) : (
            <FlatList
              data={songSearch.results}
              keyExtractor={(item) => item.syraTrackId}
              renderItem={({ item }) => (
                <SongResultRow
                  result={item}
                  isSelected={selectedSong?.syraTrackId === item.syraTrackId}
                  onSelect={handleSelectSong}
                />
              )}
              className="max-h-[300px]"
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              onEndReached={songSearch.loadMore}
              onEndReachedThreshold={0.4}
              ListFooterComponent={<ResultsFooter loading={songSearch.isFetchingNextPage} />}
            />
          )
        ) : podcastSearch.results.length === 0 ? (
          toElement(
            EmptyState({
              compact: true,
              illustration: 'media',
              title: t('profile.media.podcast.empty'),
            }),
          )
        ) : (
          <FlatList
            data={podcastSearch.results}
            keyExtractor={(item) => item.syraPodcastId}
            renderItem={({ item }) => (
              <PodcastResultRow
                result={item}
                isSelected={selectedPodcast?.syraPodcastId === item.syraPodcastId}
                onSelect={handleSelectPodcast}
              />
            )}
            className="max-h-[300px]"
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            onEndReached={podcastSearch.loadMore}
            onEndReachedThreshold={0.4}
            ListFooterComponent={<ResultsFooter loading={podcastSearch.isFetchingNextPage} />}
          />
        )}
      </View>

      {/* Selected song — start offset + save */}
      {isSongTab && selectedSong && (
        <View className="bg-muted rounded-xl p-3 mt-2">
          <View className="flex-row items-center gap-3">
            {selectedSong.artworkUrl ? (
              <Image
                source={{ uri: selectedSong.artworkUrl }}
                style={{ width: 40, height: 40, borderRadius: 6 }}
                contentFit="cover"
                transition={imageFade}
              />
            ) : (
              <View
                className="rounded-md bg-background items-center justify-center"
                style={{ width: 40, height: 40 }}
              >
                <RiMusic2Line size="md" fill={colors.textSecondary} />
              </View>
            )}
            <View className="flex-1 shrink">
              <Text className="text-foreground text-[15px] font-semibold" numberOfLines={1}>
                {selectedSong.title}
              </Text>
              <Text className="text-muted-foreground text-[13px]" numberOfLines={1}>
                {selectedSong.artist}
              </Text>
            </View>
          </View>

          {maxStartSec > 0 && (
            <View className="flex-row items-center justify-between mt-3">
              <Text className="text-muted-foreground text-[13px]">
                {t('profile.media.song.startsAt', { time: formatDuration(startSec) })}
              </Text>
              <View className="flex-row items-center gap-3">
                <Pressable
                  onPress={decrementStart}
                  disabled={startSec <= 0}
                  accessibilityRole="button"
                  accessibilityLabel={t('profile.media.song.startEarlier')}
                  hitSlop={tokens.hitSlop.md}
                  className="rounded-full bg-background items-center justify-center"
                  style={{ width: 32, height: 32, opacity: startSec <= 0 ? 0.4 : 1 }}
                >
                  <Text className="text-foreground text-lg font-semibold leading-none">{'−'}</Text>
                </Pressable>
                <Text className="text-foreground text-[15px] font-semibold tabular-nums">
                  {formatDuration(startSec)}
                </Text>
                <Pressable
                  onPress={incrementStart}
                  disabled={startSec >= maxStartSec}
                  accessibilityRole="button"
                  accessibilityLabel={t('profile.media.song.startLater')}
                  hitSlop={tokens.hitSlop.md}
                  className="rounded-full bg-background items-center justify-center"
                  style={{ width: 32, height: 32, opacity: startSec >= maxStartSec ? 0.4 : 1 }}
                >
                  <Text className="text-foreground text-lg font-semibold leading-none">+</Text>
                </Pressable>
              </View>
            </View>
          )}

          <Pressable
            onPress={handleSaveSong}
            disabled={saving}
            accessibilityRole="button"
            accessibilityLabel={t('profile.media.save')}
            className="mt-3 rounded-full bg-primary py-2.5 items-center justify-center"
            style={{ opacity: saving ? 0.6 : 1 }}
          >
            {saving ? (
              <SpinnerIcon size={20} color={colors.primaryForeground} />
            ) : (
              <Text
                className="text-[15px] font-semibold"
                style={{ color: colors.primaryForeground }}
              >
                {t('profile.media.save')}
              </Text>
            )}
          </Pressable>
        </View>
      )}

      {/* Selected podcast — save (no start offset, no preview) */}
      {!isSongTab && selectedPodcast && (
        <View className="bg-muted rounded-xl p-3 mt-2">
          <View className="flex-row items-center gap-3">
            {selectedPodcast.artworkUrl ? (
              <Image
                source={{ uri: selectedPodcast.artworkUrl }}
                style={{ width: 40, height: 40, borderRadius: 6 }}
                contentFit="cover"
                transition={imageFade}
              />
            ) : (
              <View
                className="rounded-md bg-background items-center justify-center"
                style={{ width: 40, height: 40 }}
              >
                <RiMic2Line size="md" fill={colors.textSecondary} />
              </View>
            )}
            <View className="flex-1 shrink">
              <Text className="text-foreground text-[15px] font-semibold" numberOfLines={1}>
                {selectedPodcast.title}
              </Text>
              {selectedPodcast.author ? (
                <Text className="text-muted-foreground text-[13px]" numberOfLines={1}>
                  {selectedPodcast.author}
                </Text>
              ) : null}
            </View>
          </View>

          <Pressable
            onPress={handleSavePodcast}
            disabled={saving}
            accessibilityRole="button"
            accessibilityLabel={t('profile.media.save')}
            className="mt-3 rounded-full bg-primary py-2.5 items-center justify-center"
            style={{ opacity: saving ? 0.6 : 1 }}
          >
            {saving ? (
              <SpinnerIcon size={20} color={colors.primaryForeground} />
            ) : (
              <Text
                className="text-[15px] font-semibold"
                style={{ color: colors.primaryForeground }}
              >
                {t('profile.media.save')}
              </Text>
            )}
          </Pressable>
        </View>
      )}

      {/* Remove the currently pinned media (song or podcast) */}
      {currentMedia && (
        <Pressable
          onPress={handleRemove}
          disabled={saving}
          accessibilityRole="button"
          accessibilityLabel={t('profile.media.remove')}
          className="flex-row items-center justify-center gap-2 mt-3 py-2.5"
        >
          <RiDeleteBinLine size="sm" fill={colors.error} />
          <Text className="text-[15px] font-semibold" style={{ color: colors.error }}>
            {t('profile.media.remove')}
          </Text>
        </Pressable>
      )}
    </View>
  );
});
