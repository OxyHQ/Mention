import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Image } from 'expo-image';
import { Avatar } from '@oxy.so/bloom/avatar';
import { Button } from '@oxy.so/bloom/button';
import { OxyPlay } from '@oxy.so/bloom/icons/OxyPlay';
import { OxyPause } from '@oxy.so/bloom/icons/OxyPause';
import { RiMapPinLine } from '@oxy.so/bloom/icons/RiMapPinLine';
import { Search } from '@oxy.so/bloom/search';
import { Slider } from '@oxy.so/bloom/slider';
import { Loading } from '@oxy.so/bloom/loading';
import { Text } from '@oxy.so/bloom/typography';
import { useInfiniteCatalogSearch } from '@/hooks/useInfiniteCatalogSearch';
import { useProfileSongPreview } from '@/hooks/useProfileSongPreview';
import { formatDuration } from '@/utils/formatDuration';
import type { NewLayer } from './storyLayerDraft';
import { findPeople, findPlaces } from './stickerSearchService';
import { AddButton, StickerField } from './StoryStickerFields';
import { useStickerSearch } from './useStickerSearch';

interface SearchProps {
  signal: AbortSignal;
  onAdd: (layer: NewLayer) => void;
}

export function PickerSearch({
  label,
  value,
  onChangeText,
}: {
  label: string;
  value: string;
  onChangeText: (term: string) => void;
}) {
  return (
    <Search
      testID="story-sticker-search"
      label={label}
      value={value}
      onChangeText={onChangeText}
      onClearText={() => onChangeText('')}
      autoCapitalize="none"
      autoCorrect={false}
    />
  );
}

export function PickerError({ retry }: { retry?: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <Text accessibilityRole="alert">{t('stories.actionFailed')}</Text>
      {retry && (
        <Button appearance="plain" onPress={retry}>
          {t('common.retry')}
        </Button>
      )}
    </>
  );
}

export function PersonOrPlace({
  page,
  signal,
  onAdd,
}: SearchProps & { page: 'mention' | 'location' }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const term = query.trim();
  const names = term.replace(/^@/, '');
  const person = page === 'mention';
  const people = useStickerSearch(person ? names : '', findPeople, signal, 1, 250);
  const places = useStickerSearch(person ? '' : term, findPlaces, signal, 3);
  const { loading, failed, retry, rows } = person ? people : places;
  return (
    <>
      <PickerSearch
        label={t(person ? 'stories.create.mentionSearch' : 'stories.create.placeSearch')}
        value={query}
        onChangeText={setQuery}
      />
      {loading ? (
        <Loading accessibilityLabel={t('common.loading')} />
      ) : failed ? (
        <PickerError retry={retry} />
      ) : (
        !rows.length &&
        (person ? names.length > 0 : term.length >= 3) && (
          <Text>{t(person ? 'stories.create.noPeople' : 'stories.create.noPlaces')}</Text>
        )
      )}
      {people.rows.map(({ user, handle }) => (
        <Pressable
          key={user.id}
          testID={`story-mention-${user.id}`}
          accessibilityRole="button"
          className="flex-row items-center gap-3 py-2"
          onPress={() => onAdd({ kind: 'mention', text: handle, mentionedUserId: user.id })}
        >
          <Avatar account={user} size="md" />
          <View className="shrink">
            <Text variant="body-semibold" numberOfLines={1}>
              {user.name?.displayName || handle}
            </Text>
            {!!user.name?.displayName && <Text numberOfLines={1}>{handle}</Text>}
          </View>
        </Pressable>
      ))}
      {places.rows.map(({ location, detail }, index) => (
        <Pressable
          key={location.placeId || index}
          testID={`story-place-${index}`}
          accessibilityRole="button"
          className="flex-row items-center gap-3 py-2"
          onPress={() => onAdd({ kind: 'location', text: location.name, location })}
        >
          <RiMapPinLine size="lg" />
          <View className="shrink">
            <Text variant="body-semibold" numberOfLines={1}>
              {location.name}
            </Text>
            {!!detail && <Text numberOfLines={1}>{detail}</Text>}
          </View>
        </Pressable>
      ))}
    </>
  );
}

interface Song {
  syraTrackId: string;
  title: string;
  artist: string;
  artworkUrl?: string;
  durationSec?: number;
  previewAvailable: boolean;
  previewUrl?: string;
}

function SongRow({ song, choose }: { song: Song; choose?: () => void }) {
  const { t } = useTranslation();
  const { isPlaying, isLoading, toggle } = useProfileSongPreview(song.previewUrl);
  const active = isPlaying || isLoading;
  return (
    <View className="flex-row items-center gap-2">
      <Pressable
        testID={`story-song-${song.syraTrackId}`}
        className="flex-row items-center flex-1 gap-3 py-2"
        disabled={!choose}
        accessibilityRole={choose ? 'button' : 'text'}
        onPress={choose}
      >
        {song.artworkUrl && (
          <Image
            source={{ uri: song.artworkUrl }}
            style={{ width: 40, height: 40, borderRadius: 8 }}
          />
        )}
        <View className="shrink">
          <Text variant="body-semibold" numberOfLines={1}>
            {song.title}
          </Text>
          <Text numberOfLines={1}>{song.artist}</Text>
        </View>
      </Pressable>
      {song.previewUrl && (
        <Button
          iconOnly
          appearance="plain"
          icon={active ? OxyPause : OxyPlay}
          accessibilityLabel={t(
            active ? 'stories.create.stopSnippet' : 'stories.create.playSnippet',
          )}
          onPress={toggle}
        />
      )}
    </View>
  );
}

export function SongPicker({ prompt, onAdd, signal }: SearchProps & { prompt: boolean }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [words, setWords] = useState('');
  const [song, setSong] = useState<Song>();
  const [startSec, setStart] = useState(0);
  const results = useInfiniteCatalogSearch<Song>('song', query, {
    enabled: !song && !signal.aborted,
  });
  const songs = results.results.filter(
    (entry) => entry.previewAvailable && entry.syraTrackId && entry.title && entry.artist,
  );
  const maximum = Math.max(0, Math.min(3600, Math.floor(song?.durationSec ?? 0) - 15));
  const add = () => {
    if (!song) return;
    const music = {
      trackId: song.syraTrackId,
      title: song.title,
      artist: song.artist,
      startSec,
      coverUrl: song.artworkUrl,
    };
    onAdd(
      prompt
        ? { kind: 'add_yours', text: words.trim(), addYours: { variant: 'music' }, music }
        : { kind: 'music', text: music.title, subtitle: music.artist, music },
    );
  };
  return (
    <>
      {prompt && (
        <StickerField
          label={t('stories.create.prompt')}
          placeholder={t('stories.create.addYoursMusicPlaceholder')}
          limit={80}
          value={words}
          setValue={setWords}
        />
      )}
      {song ? (
        <>
          <SongRow song={song} />
          {maximum > 0 && (
            <Slider
              testID="story-song-start"
              label={t('stories.create.songStart')}
              value={startSec}
              formatValue={formatDuration}
              min={0}
              max={maximum}
              step={1}
              onValueChange={setStart}
            />
          )}
          <Button appearance="plain" onPress={() => setSong(undefined)}>
            {t('stories.create.otherSong')}
          </Button>
          <AddButton onPress={prompt && !words.trim() ? undefined : add} />
        </>
      ) : (
        <>
          <PickerSearch
            label={t('stories.create.songSearch')}
            value={query}
            onChangeText={setQuery}
          />
          {results.isLoading ? (
            <Loading accessibilityLabel={t('common.loading')} />
          ) : results.isError ? (
            <PickerError />
          ) : (
            results.hasQuery && !songs.length && <Text>{t('stories.create.noSongs')}</Text>
          )}
          {songs.map((entry) => (
            <SongRow
              key={entry.syraTrackId}
              song={entry}
              choose={() => {
                setSong(entry);
                setStart(0);
              }}
            />
          ))}
        </>
      )}
    </>
  );
}
