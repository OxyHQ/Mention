import { ResumeBar } from '@/components/videos/ResumeBar';
import { memo, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ImageLoadEventData } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useTranslation } from 'react-i18next';
import { useIsRtl, usePrefersReducedMotion } from '@oxy.so/bloom/hooks';
import { OxyVideo } from '@oxy.so/bloom/icons/OxyVideo';
import type { CatalogFilm } from '@mention/shared-types/film';
import { Link } from '@/lib/navigation/router';
import VideoPlayer from '@/components/common/VideoPlayer';
import { CatalogImage } from './CatalogImage';
import { filmArtwork, filmDetailsLine } from './catalog';
import {
  filmCoverLayout,
  filmLogo,
  filmLogoAspect,
  filmLogoWidth,
  keepOriginal,
  type FilmLogoSource,
  type FilmSurface,
} from './filmCover';
import { filmTarget } from './watchRoutes';

/** Newly published lettering may not have dimensions in the listing yet.
 * Measure it from the existing download. Only the fixed-size card overlay
 * changes, so neither the shelf nor the controls below a heading move. */
function useCardLogo(logo?: FilmLogoSource) {
  const [measured, setMeasured] = useState<FilmLogoSource['image']>();
  if (!logo || (logo.image.width && logo.image.height)) return { logo };
  if (measured?.url === logo.image.url) return { logo: { ...logo, image: measured } };
  return {
    logo,
    onLoad: ({ source: { width, height } }: ImageLoadEventData) => {
      if (width > 0 && height > 0) setMeasured({ ...logo.image, width, height });
    },
  };
}

export function FilmLogo({
  logo,
  scale,
  surface,
  darkInk = false,
  onLoad,
}: {
  logo: FilmLogoSource;
  scale: number;
  surface: FilmSurface;
  darkInk?: boolean;
  onLoad?: (event: ImageLoadEventData) => void;
}) {
  const rtl = useIsRtl();
  const { image, alt } = logo;
  const aspect = filmLogoAspect(image);
  const hero = surface === 'hero';
  return (
    <CatalogImage
      key={image.url}
      image={image}
      rendition={hero ? undefined : image.thumbUrl}
      accessibilityLabel={alt}
      onLoad={onLoad}
      priority={hero ? 'high' : 'normal'}
      loading={hero ? 'eager' : 'lazy'}
      contentFit="contain"
      contentPosition={hero ? (rtl ? 'right' : 'left') : 'center'}
      style={{
        width: filmLogoWidth(aspect, scale, surface),
        aspectRatio: hero ? aspect : Math.max(aspect, surface === 'portrait' ? 0.67 : 1.06),
        maxHeight: hero ? 142 : undefined,
      }}
      fallback={
        <Text
          className={hero ? 'text-2xl font-bold text-white' : 'text-base font-bold'}
          style={{ color: darkInk ? '#000' : '#fff' }}
          numberOfLines={2}
        >
          {alt}
        </Text>
      }
    />
  );
}

export function FilmArt({
  film,
  portrait = false,
  seed,
  detail = false,
  logo: suppliedLogo,
}: {
  film: CatalogFilm;
  portrait?: boolean;
  seed?: string;
  detail?: boolean;
  logo?: FilmLogoSource;
}) {
  const rtl = useIsRtl();
  const { logo, onLoad } = useCardLogo(suppliedLogo);
  if (film.sensitiveContent) return null;
  const surface = portrait ? 'portrait' : 'landscape';
  const image =
    (detail ? filmArtwork(film, 'hero', seed) : undefined) ?? filmArtwork(film, surface, seed);
  const original = keepOriginal(film);
  const layout = !original && logo ? filmCoverLayout(film, portrait, logo.image) : undefined;
  const { alignment, zoom } = layout ?? {};
  const side = alignment === 'leading' || alignment === 'trailing';
  const leading = alignment === 'leading' || alignment === 'bottomLeading';
  const trailing = alignment === 'trailing' || alignment === 'bottomTrailing';
  const top = alignment === 'top';
  const dark = film.logoInk === 'dark';
  const ink = dark ? '255,255,255' : '0,0,0';
  return (
    <>
      {image && (
        <CatalogImage
          key={image.url}
          image={image}
          rendition={detail ? undefined : image.thumbUrl}
          priority={detail ? 'high' : 'normal'}
          loading={detail ? 'eager' : 'lazy'}
          contentFit={original ? 'contain' : 'cover'}
          style={[
            StyleSheet.absoluteFill,
            zoom && zoom > 1 ? { transform: [{ scale: zoom }] } : null,
          ]}
        />
      )}
      {logo && layout && (
        <LinearGradient
          pointerEvents="none"
          colors={[`rgba(${ink},0)`, `rgba(${ink},0)`, `rgba(${ink},0.85)`]}
          start={side ? { x: leading !== rtl ? 1 : 0, y: 0.5 } : { x: 0.5, y: top ? 1 : 0 }}
          end={side ? { x: leading !== rtl ? 0 : 1, y: 0.5 } : { x: 0.5, y: top ? 0 : 1 }}
          style={[
            StyleSheet.absoluteFill,
            {
              alignItems: leading ? 'flex-start' : trailing ? 'flex-end' : 'center',
              justifyContent: side ? 'center' : top ? 'flex-start' : 'flex-end',
              padding: portrait ? 8 : 12,
            },
          ]}
        >
          <FilmLogo
            logo={logo}
            surface={surface}
            scale={layout.scale}
            darkInk={dark}
            onLoad={onLoad}
          />
        </LinearGradient>
      )}
    </>
  );
}

export const FilmCard = memo(function FilmCard({
  film,
  portrait = false,
  seed,
  position,
  details,
  duration,
}: {
  film: CatalogFilm;
  portrait?: boolean;
  seed?: string;
  position?: number;
  details?: boolean;
  duration?: number | null;
}) {
  const { t, i18n } = useTranslation();
  const logo = filmLogo(film, i18n.resolvedLanguage || i18n.language);
  const [hovered, setHovered] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const trailer =
    !film.sensitiveContent && !keepOriginal(film) && !reducedMotion && film.trailer?.hlsUrl;
  useEffect(() => {
    if (!hovered || !trailer) return;
    const timeout = setTimeout(() => setPreviewing(true), 350);
    return () => clearTimeout(timeout);
  }, [hovered, trailer]);
  const stopPreview = () => {
    setHovered(false);
    setPreviewing(false);
  };
  const startPreview = trailer ? () => setHovered(true) : undefined;
  const episode = [
    film.series?.season && `S${film.series.season}`,
    film.series?.episode && `E${film.series.episode}`,
  ]
    .filter(Boolean)
    .join(' ');
  const title = [film.series?.title || logo?.alt || film.title, episode]
    .filter(Boolean)
    .join(' · ');
  const facts = filmDetailsLine(film, t);
  return (
    <Link asChild href={filmTarget(film.id, undefined, details)}>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`${title}, ${facts}`}
        className="w-full gap-2 rounded-xl focus-visible:bg-muted hover:bg-muted"
        onHoverIn={startPreview}
        onHoverOut={stopPreview}
        onFocus={startPreview}
        onBlur={stopPreview}
      >
        <View
          className="w-full overflow-hidden rounded-xl bg-muted"
          style={{ aspectRatio: portrait ? 2 / 3 : 16 / 9 }}
        >
          {film.sensitiveContent ? (
            <View className="flex-1 items-center justify-center gap-2 bg-black px-3">
              <OxyVideo size="lg" fill="white" />
              <Text className="text-center text-sm font-semibold text-white">
                {t('watch.films.graphicContent', { age: film.ageRating || '18' })}
              </Text>
            </View>
          ) : previewing && trailer ? (
            <VideoPlayer
              gif
              src={trailer}
              poster={film.backdrop?.thumbUrl || film.backdrop?.url}
              style={StyleSheet.absoluteFill}
            />
          ) : (
            <FilmArt film={film} portrait={portrait} seed={seed} logo={logo} />
          )}
          <ResumeBar position={position} duration={duration || film.runtimeMinutes * 60} />
        </View>
        {(!logo || film.series || position !== undefined) && (
          <View className="gap-0.5 px-1">
            <Text className="font-semibold text-sm text-foreground" numberOfLines={1}>
              {title}
            </Text>
            <Text className="text-xs text-muted-foreground" numberOfLines={1}>
              {facts}
            </Text>
          </View>
        )}
      </Pressable>
    </Link>
  );
});
