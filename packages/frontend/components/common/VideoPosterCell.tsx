import React, { useCallback, useMemo, useState } from 'react';
import { View, type TextStyle } from 'react-native';
import { Image } from 'expo-image';
import { RiPlayFill } from '@oxy.so/bloom/icons/RiPlayFill';
import { RiFilmLine } from '@oxy.so/bloom/icons/RiFilmLine';
import { formatCompactNumber } from '@/utils/formatNumber';
import { formatDuration } from '@/utils/formatDuration';
import { useImageTransition } from '@/hooks/useImageTransition';
import { PosterWithBackdrop } from './MediaBackdrop';
import { SensitiveThumbnail } from './SensitiveMediaCover';

import { Embed, HStack, RawText, VStack, toElement } from '@oxy.so/bloom-language';

import { Icon, defineTokens } from '@oxy.so/bloom-language';

interface VideoPosterCellProps {
  /**
   * Static poster URL: an Oxy `thumb` variant for native assets, or the backend
   * `/media/poster` frame for federated videos. Undefined → icon placeholder.
   */
  posterUri?: string;
  /** The post is warned: the poster is not requested and the tile says why. */
  concealed?: boolean;
  size: number;
  height?: number;
  /** Stored width / height of THIS cell's video; read by landscape cells only. */
  aspectRatio?: number;
  placeholderColor: string;
  /**
   * Play count for the post this cell's media belongs to.
   *
   * PER-POST, not per-media: two videos in one post carry the same number, the
   * same way the media grid's carousel chip paints on every one of a post's
   * cells. Absent or zero means genuinely zero — `views` carries no privacy gate
   * on the way out of hydration, unlike likes/boosts/replies/saves — so the
   * count is simply omitted rather than shown as `0`.
   *
   * The type is deliberately `number | null | undefined`: a zero-view post
   * arrives as `null` from the API and web's in-memory store, but as `0` after
   * the native SQLite round-trip (`views_count` is a numeric column, and
   * `0 ?? null` is `0`). Both must render identically.
   */
  views?: number | null;
  /** Duration of THIS cell's video, in seconds. Per-item, so per-cell correct. */
  durationSec?: number;
  /**
   * Darken the poster behind the metadata row. The media grid mixes videos with
   * photos and needs the contrast; an all-video grid would only be dimming
   * itself uniformly for no signal.
   */
  scrim?: boolean;
}

// Placeholder video icon size, per grid density (matches each grid's original).
const SCRIM_PLACEHOLDER_ICON_SIZE = 32;
const PLAIN_PLACEHOLDER_ICON_SIZE = 24;

// Metadata row: the play glyph reads as a marker beside its count, so it is
// sized to the text rather than to a tappable target.
const META_PLAY_ICON_SIZE = 12;

// Translucent overlay/scrim colors — functional alpha layers over the poster,
// not theme/brand colors, so they live here as named constants.
const SCRIM_BG = 'rgba(0, 0, 0, 0.2)';
const META_TEXT_COLOR = 'white';

const appColors = defineTokens({ color: { META_TEXT_COLOR } });

/**
 * A single static video grid cell: a paused poster image (no live decoder), a
 * play count and a duration — playback happens only in the fullscreen reels
 * screen on tap. Shared by the profile media + videos grids; `scrim` selects
 * whether the poster is darkened behind the metadata. Memoized so cells never
 * remount on parent re-render.
 *
 * The metadata row lives here rather than beside each grid's `renderCell` so the
 * two grids cannot drift apart pixel-wise, and so its z-order against the media
 * grid's carousel chip is defined in one place.
 *
 * A square or upright cell is always FILLED by the poster. A landscape cell
 * shows the whole of a poster whose shape differs from its own, over a blurred
 * copy of it: cropping would keep only a third of a vertical video.
 *
 * The poster (especially the federated `/media/poster` frame) can 404 / fail to
 * load → falls back to the video-icon placeholder, never a broken image.
 */
const VideoPosterCell = React.memo<VideoPosterCellProps>(
  ({
    posterUri,
    concealed,
    size,
    height = size,
    aspectRatio,
    placeholderColor,
    views,
    durationSec,
    scrim,
  }) => {
    const imageFade = useImageTransition(150);
    const containerStyle = useMemo(
      () => ({ width: size, height, overflow: 'hidden' as const }),
      [size, height],
    );
    const [posterFailed, setPosterFailed] = useState(false);
    // A new poster has not failed yet. Reset during render rather than in an
    // effect, so a new URI never renders one committed frame of the previous
    // one's placeholder.
    const [failedUri, setFailedUri] = useState(posterUri);
    if (failedUri !== posterUri) {
      setFailedUri(posterUri);
      setPosterFailed(false);
    }

    const handlePosterError = useCallback(() => setPosterFailed(true), []);

    const placeholderIconSize = scrim ? SCRIM_PLACEHOLDER_ICON_SIZE : PLAIN_PLACEHOLDER_ICON_SIZE;
    // Both guards are on the VALUE, not on its absence. A zero count is not
    // information and the two platforms disagree on how they spell it (see the
    // `views` prop); a zero duration would render `0:00`, which claims a length
    // the clip does not have. Callers today read duration through
    // `readMediaDurationSec`, which already rejects `<= 0` — but the component
    // owns its own contract, and the next caller will not know that.
    const viewsLabel = typeof views === 'number' && views > 0 ? formatCompactNumber(views) : null;
    const durationLabel =
      typeof durationSec === 'number' && durationSec > 0 ? formatDuration(durationSec) : null;

    return (
      <View className="bg-muted" style={containerStyle}>
        {concealed ? (
          <SensitiveThumbnail iconSize={placeholderIconSize} color={placeholderColor} />
        ) : !posterUri || posterFailed ? (
          toElement(VStack(Embed(<RiFilmLine
            width={placeholderIconSize}
            height={placeholderIconSize}
            fill={placeholderColor}
          />)).frame({ width: 'full', height: 'full' }).background('mutedFill').align('center').justify('center'))
        ) : size > height ? (
          <PosterWithBackdrop
            uri={posterUri}
            boxAspectRatio={size / height}
            aspectRatio={aspectRatio}
            transition={imageFade}
            onError={handlePosterError}
          />
        ) : (
          <Image
            source={{ uri: posterUri }}
            style={{ width: '100%', height: '100%' }}
            contentFit="cover"
            transition={imageFade}
            cachePolicy="memory-disk"
            onError={handlePosterError}
          />
        )}
        {scrim && <View className="absolute inset-0" style={{ backgroundColor: SCRIM_BG }} />}
        {/*
          Both grids wrap this cell in a TouchableOpacity, so the row must not
          swallow the tap along the bottom strip.
        */}
        {toElement(HStack(/*
                    The play glyph is unconditional: it is the only video marker left
                    after the centered/corner affordances were removed, and an invariant
                    one means the layout never shifts as a cell is recycled onto a post
                    with a different count.
                  */ HStack(Embed(toElement(Icon(RiPlayFill).size('xs').foreground(appColors.color.META_TEXT_COLOR))), viewsLabel !== null ? RawText(viewsLabel).foreground('white').font('xs').leading('16px').weight('semibold').textShadow('0 1px 3px rgb(0 0 0 / 0.8)') : null).align('center').spacing('2xs'), durationLabel !== null ? RawText(durationLabel).foreground('white').font('xs').leading('16px').weight('semibold').textShadow('0 1px 3px rgb(0 0 0 / 0.8)') : null).padding('horizontal', 'xs').padding('bottom', 'xs').align('center').justify('between').spacing('xs').position({ bottom: 'none', left: 'none', right: 'none' }).allowsHitTesting(false))}
      </View>
    );
  },
);
VideoPosterCell.displayName = 'VideoPosterCell';

export default VideoPosterCell;
