import { useCallback, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Image } from 'expo-image';
import { launchCameraAsync, launchImageLibraryAsync } from 'expo-image-picker';
import { useAuth } from '@oxy.so/services/ui/client';
import { useStickersClient } from '@oxy.so/stickers/react';
import type { Sticker as CatalogueSticker } from '@oxy.so/stickers';
import { OXY_CLOUD_URL } from '@oxy.so/core';
import { StoryStickerChip, type StoryStickerChipKind } from '@oxy.so/bloom/chat-people';
import { Button } from '@oxy.so/bloom/button';
import { usePrefersReducedMotion } from '@oxy.so/bloom/hooks';
import { OxyCamera } from '@oxy.so/bloom/icons/OxyCamera';
import { OxyImage } from '@oxy.so/bloom/icons/OxyImage';
import { Sticker } from '@oxy.so/bloom/sticker';
import { Text } from '@oxy.so/bloom/typography';
import { toast } from '@oxy.so/bloom/toast';
import VideoPlayer from '@/components/common/VideoPlayerSlot';
import { MediaGridSkeleton } from '@/components/loading/ContentSkeleton';
import { searchGifs, selectGif, type GifItem } from '@/services/gifPicker';
import { canAddLayer, type DraftLayer, type NewLayer } from './storyLayerDraft';
import { galleryCapture, type StoryCapture } from './storyDraft';
import { findStickers, STORY_GRID_SIZE } from './stickerSearchService';
import { useStickerSearch } from './useStickerSearch';
import { AddButton, StickerField, StoryStickerFields } from './StoryStickerFields';
import { PersonOrPlace, PickerSearch, PickerError, SongPicker } from './StoryStickerSearch';

import { chips, kindFor, stickerTitle, type StickerPage } from './storyStickerPages';

interface Props {
  page: StickerPage;
  layers: DraftLayer[];
  signal: AbortSignal;
  onPage: (page: StickerPage) => void;
  onAdd: (entry: NewLayer) => void;
  choose: (action: () => Promise<NewLayer | undefined>) => void;
  busy: boolean;
}

async function pickPhoto(camera = false) {
  const pick = camera ? launchCameraAsync : launchImageLibraryAsync;
  const response = await pick({ mediaTypes: ['images'] });
  if (response.canceled) return;
  const capture = response.assets[0] && galleryCapture(response.assets[0]);
  if (capture?.kind !== 'image') throw new Error('Expected a local image');
  return capture;
}

function FramePicker({ choose, onAdd, signal }: Pick<Props, 'choose' | 'onAdd' | 'signal'>) {
  const { t } = useTranslation();
  const [caption, setCaption] = useState('');
  const [photo, setPhoto] = useState<StoryCapture>();
  const pick = (camera: boolean) =>
    choose(async () => {
      const selected = await pickPhoto(camera);
      if (selected && !signal.aborted) setPhoto(selected);
      return undefined;
    });
  return (
    <>
      {photo && (
        <Image
          source={{ uri: photo.uri }}
          contentFit="cover"
          style={{ width: 168, height: 168, alignSelf: 'center' }}
        />
      )}
      <View className="flex-row flex-wrap justify-center gap-2">
        <Button icon={OxyImage} onPress={() => pick(false)}>
          {t('stories.create.gallery')}
        </Button>
        <Button icon={OxyCamera} onPress={() => pick(true)}>
          {t('stories.create.camera')}
        </Button>
      </View>
      <StickerField
        label={t('stories.create.frameCaption')}
        placeholder={t('stories.create.frameCaptionPlaceholder')}
        value={caption}
        setValue={setCaption}
        limit={40}
      />
      <AddButton
        onPress={
          photo
            ? () =>
                onAdd({
                  kind: 'photo',
                  rotation: 356,
                  capture: photo,
                  image: photo.uri,
                  photo: {
                    frame: 'polaroid',
                    caption: caption.trim() || undefined,
                    takenAt: new Date().toISOString(),
                  },
                })
            : undefined
        }
      />
    </>
  );
}

function gifsFor(term: string, signal: AbortSignal) {
  return searchGifs(term, STORY_GRID_SIZE, signal);
}

function stickerName(sticker: CatalogueSticker) {
  return sticker.emoji[0] || sticker.keywords[0];
}

function stickerEntry(sticker: CatalogueSticker): NewLayer {
  const url = sticker.animation?.url;
  return {
    kind: 'sticker',
    image: sticker.fallback.url,
    text: stickerName(sticker),
    url: url?.startsWith(`${OXY_CLOUD_URL}/`) ? url : undefined,
  };
}

function ArtworkGrid({
  hasChips,
  page,
  term,
  signal,
  onPage,
  onAdd,
  choose,
  busy,
}: Props & { term: string; hasChips: boolean }) {
  const { t } = useTranslation();
  const client = useStickersClient();
  const reduced = usePrefersReducedMotion();
  const search = useCallback(
    (q: string, stop: AbortSignal) => findStickers(client, q, stop),
    [client],
  );
  const pictures = useStickerSearch(term, search, signal, page === 'gif' ? Infinity : 0, 400);
  const gifs = useStickerSearch(term, gifsFor, signal, page === 'stickers' ? Infinity : 0, 400);
  const cards = !term && page === 'chips';
  function pickGif(gif: GifItem) {
    choose(async () => {
      const { fileId, mp4Url } = await selectGif(gif, signal);
      return { kind: 'gif', mediaId: fileId, videoUrl: mp4Url || gif.mp4Url, text: gif.title };
    });
  }
  function group(type: 'gif' | 'stickers') {
    const { rows, loading, failed, retry } = type === 'gif' ? gifs : pictures;
    const heading = t(type === 'gif' ? 'stories.create.gifs' : 'stories.create.stickers');
    if (loading)
      return (
        <View style={cards && { width: '47%' }}>
          <MediaGridSkeleton count={cards ? 4 : 6} />
        </View>
      );
    if (failed)
      return (
        <View style={cards && { width: '47%' }}>
          <PickerError retry={retry} />
        </View>
      );
    if (!rows.length) return null;
    const tiles = rows.slice(0, cards ? 4 : STORY_GRID_SIZE).map((entry) => {
      const movie = 'previewUrl' in entry;
      const label = movie
        ? entry.title || t('stories.create.sticker.gif')
        : stickerName(entry) || t('stories.create.sticker.sticker');
      const tile = (
        <View
          key={entry.id}
          pointerEvents="none"
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            borderRadius: 8,
          }}
        >
          {movie ? (
            reduced ? (
              <Text numberOfLines={3}>{label}</Text>
            ) : (
              <VideoPlayer
                gif
                autoPlay
                loop
                src={entry.previewUrl}
                contentFit="cover"
                concealed={busy}
                style={{ width: '100%', height: '100%' }}
              />
            )
          ) : (
            <Sticker
              fallback={entry.fallback.url}
              animation={stickerEntry(entry).url}
              decorative
              paused={busy}
              style={{ width: '100%', height: '100%' }}
            />
          )}
        </View>
      );
      return cards ? (
        <View key={entry.id} className="w-1/2 p-0.5 aspect-square">
          {tile}
        </View>
      ) : (
        <Pressable
          testID={`story-${type}-${entry.id}`}
          key={entry.id}
          accessibilityRole="button"
          accessibilityLabel={label}
          className="w-1/3 p-0.5 aspect-square"
          onPress={() => (movie ? pickGif(entry) : onAdd(stickerEntry(entry)))}
        >
          {tile}
        </Pressable>
      );
    });
    if (cards)
      return (
        <Pressable
          testID={`story-open-${type}`}
          accessibilityRole="button"
          accessibilityLabel={heading}
          style={{ width: '47%', maxWidth: 156 }}
          className="items-center gap-2"
          onPress={() => onPage(type)}
        >
          <View className="flex-row flex-wrap p-2 rounded-2xl bg-white/10">{tiles}</View>
          <Text variant="body-semibold">{heading}</Text>
        </Pressable>
      );
    return (
      <View className="gap-2">
        <Text variant="body-semibold">{heading}</Text>
        <View className="flex-row flex-wrap">{tiles}</View>
      </View>
    );
  }
  return (
    <View className={cards ? 'flex-row gap-3' : 'gap-3'}>
      {page !== 'stickers' && group('gif')}
      {page !== 'gif' && group('stickers')}
      {!pictures.loading &&
        !gifs.loading &&
        !pictures.rows.length &&
        !gifs.rows.length &&
        !pictures.failed &&
        !gifs.failed &&
        !hasChips && <Text>{t('search.noResults')}</Text>}
    </View>
  );
}

function Catalogue(props: Props) {
  const { t } = useTranslation();
  const { user, oxyServices } = useAuth();
  const [query, setQuery] = useState('');
  const { onAdd, onPage, layers, page, choose } = props;
  const tap = (chip: StoryStickerChipKind) => {
    if (chip === 'avatar') {
      if (!user?.avatar) return toast(t('stories.create.noAvatar'), { type: 'info' });
      const image = user.avatar.startsWith('https://')
        ? user.avatar
        : oxyServices.assets.renderUrl(user.avatar, 'thumb');
      return onAdd({ kind: 'avatar', image });
    }
    if (chip === 'photo')
      return choose(async () => {
        const capture = await pickPhoto();
        if (capture)
          return { kind: 'photo', image: capture.uri, capture, photo: { frame: 'none' } };
      });
    onPage(chip);
  };
  const term = query.trim();
  const match = term.toLowerCase().replace(/^[@#]/, '');
  const visible =
    page === 'chips'
      ? chips.filter(
          (chip) =>
            !match ||
            chip.toLowerCase().includes(match) ||
            t(stickerTitle(chip)).toLowerCase().includes(match),
        )
      : [];
  return (
    <>
      <PickerSearch label={t('stories.create.traySearch')} value={query} onChangeText={setQuery} />
      {page === 'chips' && (
        <View className="flex-row flex-wrap justify-center gap-2">
          {visible.map((chip) => (
            <StoryStickerChip
              key={chip}
              testID={`story-chip-${chip}`}
              kind={chip}
              label={t(stickerTitle(chip))}
              disabled={!canAddLayer(layers, kindFor(chip))}
              onPress={() => tap(chip)}
            />
          ))}
        </View>
      )}
      {page !== 'chips' && (
        <Button appearance="plain" onPress={() => onPage('chips')}>
          {t('stories.create.allStickers')}
        </Button>
      )}
      <ArtworkGrid {...props} term={term} hasChips={visible.length > 0} />
    </>
  );
}

export default function StoryStickerTray(props: Props) {
  const { page, onAdd, signal, busy } = props;
  return (
    <View testID="story-sticker-tray" pointerEvents={busy ? 'none' : 'auto'} className="p-4 gap-4">
      {page === 'chips' || page === 'gif' || page === 'stickers' ? (
        <Catalogue {...props} />
      ) : page === 'mention' || page === 'location' ? (
        <PersonOrPlace {...{ page, signal, onAdd }} />
      ) : page === 'music' || page === 'addYoursMusic' ? (
        <SongPicker prompt={page === 'addYoursMusic'} {...{ signal, onAdd }} />
      ) : page === 'frames' ? (
        <FramePicker {...props} />
      ) : (
        <StoryStickerFields page={page} onAdd={onAdd} />
      )}
    </View>
  );
}
