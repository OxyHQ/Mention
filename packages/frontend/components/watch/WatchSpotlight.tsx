import { useEffect, useState } from 'react';
import { PixelRatio, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { Carousel, CarouselDots, CarouselItem } from '@oxy.so/bloom/carousel';
import { Dialog } from '@oxy.so/bloom/dialog';
import { useIsRtl, usePrefersReducedMotion } from '@oxy.so/bloom/hooks';
import { OxyArrowLeftS } from '@oxy.so/bloom/icons/OxyArrowLeftS';
import { OxyArrowRightS } from '@oxy.so/bloom/icons/OxyArrowRightS';
import { OxyPauseFill } from '@oxy.so/bloom/icons/OxyPauseFill';
import { OxyPlayFill } from '@oxy.so/bloom/icons/OxyPlayFill';
import { OxyShareBox } from '@oxy.so/bloom/icons/OxyShareBox';
import { OxyInformation } from '@oxy.so/bloom/icons/OxyInformation';
import type { CatalogFilm } from '@mention/shared-types/film';
import { useIsFocused, useRouter } from '@/lib/navigation/router';
import { shareLink } from '@/utils/shareLink';
import { webUrl } from '@/utils/webUrl';
import { FilmArt, FilmLogo } from './FilmArt';
import { CatalogImage } from './CatalogImage';
import { filmLogo, type FilmLogoSource } from './filmCover';
import { filmArtwork, filmDetailsLine, spotlightImage } from './catalog';
import { watchAddress } from './watchRoutes';

export const glassColors = { background: 'rgba(60,60,63,0.70)', foreground: '#fff' };
export const playColors = { background: '#fff', foreground: '#000' };

export function FilmShare({ film }: { film: CatalogFilm }) {
  const { t } = useTranslation();
  return (
    <Button
      iconOnly
      leadingIcon={OxyShareBox}
      accessibilityLabel={t('videos.share')}
      colors={glassColors}
      onPress={() =>
        void shareLink({
          title: film.title,
          url: webUrl(watchAddress(film.id)),
          copiedToast: t('widgetMenu.linkCopied'),
          errorToast: t('widgetMenu.shareFailed'),
        })
      }
    />
  );
}

export function spotlightHeight(width: number) {
  return width < 620
    ? Math.min(512, Math.max(420, width / 0.88))
    : Math.min(560, Math.max(384, width / 2.2));
}

export function FilmHeroShade({ compact }: { compact: boolean }) {
  const rtl = useIsRtl();
  const shadeWidth = compact ? 0.8 : 0.76;
  return (
    <>
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(0,0,0,0.82)', 'rgba(0,0,0,0)']}
        start={{ x: rtl ? 1 : 0, y: 1 }}
        end={{ x: rtl ? 1 - shadeWidth : shadeWidth, y: 0.38 }}
        style={StyleSheet.absoluteFill}
      />
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(0,0,0,0.4)', 'transparent', 'transparent', '#000']}
        locations={[0, 0.3, 0.6, 1]}
        style={StyleSheet.absoluteFill}
      />
    </>
  );
}

/** The banner and detail page share a dark shade. Dark lettering would disappear on it. */
export function FilmHeading({
  film,
  logo,
  mode,
}: {
  film: CatalogFilm;
  logo?: FilmLogoSource;
  mode: 'compact' | 'hero' | 'detail';
}) {
  const label = logo?.alt || film.title;
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={label}>
      {logo && film.logoInk !== 'dark' ? (
        <FilmLogo
          logo={logo}
          surface={mode === 'detail' ? 'landscape' : 'hero'}
          scale={(film.logoScale ?? 1) * (mode === 'detail' ? 1.5 : mode === 'compact' ? 2.1 : 1.2)}
        />
      ) : (
        <Text className="text-2xl font-bold text-white" numberOfLines={2}>
          {label}
        </Text>
      )}
    </View>
  );
}

export function WatchSpotlight({
  titles,
  width,
  seed,
}: {
  titles: CatalogFilm[];
  width: number;
  seed?: string;
}) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const focused = useIsFocused();
  const rtl = useIsRtl();
  const reduceMotion = usePrefersReducedMotion();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [details, setDetails] = useState(false);
  const compact = width < 620;
  const height = spotlightHeight(width);
  const count = titles.length;
  const page = index % count;
  const film = titles[page];
  const logo = filmLogo(film, i18n.resolvedLanguage || i18n.language);
  const facts = filmDetailsLine(film, t);
  useEffect(() => {
    if (count < 2 || paused || details || reduceMotion || !focused) return;
    const timeout = setTimeout(() => setIndex((page + 1) % count), 7000);
    return () => clearTimeout(timeout);
  }, [count, paused, details, reduceMotion, focused, page]);
  const play = (
    <Button
      colors={playColors}
      size={compact ? 'sm' : 'md'}
      leadingIcon={OxyPlayFill}
      onPress={() => {
        setDetails(false);
        router.push({ pathname: '/watch/[id]', params: { id: film.id } });
      }}
    >
      {t('watch.films.play')}
    </Button>
  );
  const controls = count > 1 && (
    <View className="flex-row items-center justify-center gap-2">
      <Button
        iconOnly
        leadingIcon={rtl ? OxyArrowRightS : OxyArrowLeftS}
        colors={glassColors}
        accessibilityLabel={t('videos.previous')}
        onPress={() => setIndex((page + count - 1) % count)}
      />
      <CarouselDots
        count={count}
        index={page}
        appearance="onMedia"
        onIndexChange={setIndex}
        dotLabel={(n) => titles[n - 1]?.title ?? ''}
      />
      <Button
        iconOnly
        leadingIcon={rtl ? OxyArrowLeftS : OxyArrowRightS}
        colors={glassColors}
        accessibilityLabel={t('videos.next')}
        onPress={() => setIndex((page + 1) % count)}
      />
      {!reduceMotion && (
        <Button
          iconOnly
          leadingIcon={paused ? OxyPlayFill : OxyPauseFill}
          colors={glassColors}
          accessibilityLabel={t(paused ? 'videos.play' : 'videos.pause')}
          onPress={() => setPaused(!paused)}
        />
      )}
    </View>
  );
  return (
    <View testID="watch-spotlight" className="w-full overflow-hidden bg-black" style={{ height }}>
      <Carousel
        index={page}
        onIndexChange={setIndex}
        accessibilityLabel={t('watch.title')}
        showArrows={false}
        showDots={false}
        gap={0}
        loop
      >
        {titles.map((item, i) => {
          const art = filmArtwork(item, 'hero', seed);
          return (
            <CarouselItem key={item.id} accessibilityLabel={item.title}>
              {art && (
                <CatalogImage
                  key={art.url}
                  image={art}
                  rendition={spotlightImage(art, width, PixelRatio.get())}
                  placeholder={page === i ? art?.thumbUrl : undefined}
                  placeholderContentFit="cover"
                  priority={page === i ? 'high' : 'low'}
                  loading={
                    page === i || (!reduceMotion && !paused && (page + 1) % count === i)
                      ? 'eager'
                      : 'lazy'
                  }
                  contentFit="cover"
                  style={{ width: '100%', height }}
                />
              )}
            </CarouselItem>
          );
        })}
      </Carousel>
      <FilmHeroShade compact={compact} />
      <View
        pointerEvents="box-none"
        style={[StyleSheet.absoluteFill, { padding: compact ? 16 : 40 }]}
        className="justify-end gap-4"
      >
        <View key={film.id} pointerEvents="none" className="gap-3">
          <FilmHeading film={film} logo={logo} mode={compact ? 'compact' : 'hero'} />
          <Text className="text-sm font-semibold text-white" numberOfLines={2}>
            {facts}
          </Text>
          {!compact && !!film.synopsis && (
            <Text className="text-base text-white leading-[22px] max-w-[480px]" numberOfLines={3}>
              {film.synopsis}
            </Text>
          )}
        </View>
        <View
          pointerEvents="box-none"
          className="flex-row flex-wrap items-center justify-between gap-2"
        >
          <View className="flex-row flex-wrap items-center gap-2">
            {play}
            <Button
              size={compact ? 'sm' : 'md'}
              accessibilityLabel={t('watch.films.moreInfo')}
              iconOnly={width < 360}
              leadingIcon={OxyInformation}
              colors={glassColors}
              onPress={() => setDetails(true)}
            >
              {width >= 360 && t('watch.films.moreInfo')}
            </Button>
            <FilmShare film={film} />
          </View>
          {!compact && controls}
        </View>
        {compact && controls}
      </View>
      {details && (
        <Dialog open title={film.title} label={film.title} onClose={() => setDetails(false)}>
          <View className="gap-3">
            <View className="w-full aspect-video overflow-hidden rounded-xl">
              <FilmArt film={film} seed={seed} logo={logo} detail />
            </View>
            <Text className="text-sm text-muted-foreground">{facts}</Text>
            <Text className="text-base text-foreground leading-6">{film.synopsis}</Text>
            {!!film.director && (
              <Text className="text-sm text-muted-foreground">
                {t('watch.films.directedBy', { name: film.director })}
              </Text>
            )}
            <View className="flex-row items-center gap-2">
              {play}
              <FilmShare film={film} />
            </View>
          </View>
        </Dialog>
      )}
    </View>
  );
}
