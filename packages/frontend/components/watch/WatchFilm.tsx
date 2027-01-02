import { useMemo, useState, type ReactNode } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { Dialog } from '@oxy.so/bloom/dialog';
import { useContainerWidth } from '@oxy.so/bloom/hooks';
import { useScreenInsets } from '@oxy.so/bloom/screen';
import { OxyPlayFill } from '@oxy.so/bloom/icons/OxyPlayFill';
import type { CatalogFilmDetail, FilmAudioTrack, FilmSubtitle } from '@mention/shared-types/film';
import { SEO } from '@/components/SEO';
import { WatchVideoSkeleton } from '@/components/loading/ContentSkeleton';
import { WatchCaptionsToggle } from '@/components/videos/WatchCaptionsToggle';
import { WatchPlayerSurface } from '@/components/videos/WatchPlayerSurface';
import { useTrendsStore } from '@/stores/trendsStore';
import { filmMedia } from '@/components/videos/watchMedia';
import { Redirect, useIsFocused, useRouter } from '@/lib/navigation/router';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { openExternalLink } from '@/utils/openExternalLink';
import { webUrl } from '@/utils/webUrl';
import { resumePoint } from '@/components/videos/resumePoint';
import { FilmArt, FilmCard } from './FilmArt';
import { filmLogo, keepOriginal } from './filmCover';
import { FilmHeading, FilmHeroShade, FilmShare, playColors } from './WatchSpotlight';
import { WatchShelf } from './WatchShelf';
import { filmArtwork, filmDetailsLine, relatedFilms } from './catalog';
import { readFilm, readWatchPosition, useWatchCatalog } from './watchData';
import { filmTarget, watchAddress } from './watchRoutes';

function CreditLink({ url, label }: { url: string; label: string }) {
  return (
    <Text
      accessibilityRole="link"
      className="text-sm font-semibold text-foreground underline"
      onPress={() => void openExternalLink(url)}
    >
      {label}
    </Text>
  );
}

function CreditLine({ text, license }: { text: string; license: CatalogFilmDetail['license'] }) {
  return (
    <View className="flex-row flex-wrap items-center gap-2">
      <Text className="text-sm text-muted-foreground">{text}</Text>
      <CreditLink label={license.name} url={license.url} />
    </View>
  );
}

function TitleLogoCredit({ film }: { film: CatalogFilmDetail }) {
  const { t, i18n } = useTranslation();
  // The detail endpoint selects the credit. A list-only response needs the
  // very same language and fallback choice used by the heading.
  const logo =
    film.titleLogoCredit ?? filmLogo(film, i18n.resolvedLanguage || i18n.language)?.credit;
  if (!logo) return null;
  return (
    <CreditLine
      text={t('watch.films.titleLogoCredit', { credit: logo.credit })}
      license={logo.license}
    />
  );
}

function Credits({
  title,
  tracks,
}: {
  title: string;
  tracks?: Array<FilmSubtitle | FilmAudioTrack>;
}) {
  if (!tracks?.length) return null;
  return (
    <View className="gap-2">
      <Text accessibilityRole="header" className="text-base font-semibold text-foreground">
        {title}
      </Text>
      {tracks.map((track) => (
        <View key={`${track.language}:${track.label}`} className="flex-row flex-wrap gap-1">
          <Text className="text-sm text-muted-foreground">{track.label} · </Text>
          <CreditLink label={track.credit} url={track.creditUrl} />
          <CreditLink label={track.license.name} url={track.license.url} />
        </View>
      ))}
    </View>
  );
}

function FilmAbout({ film, onClose }: { film: CatalogFilmDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const { permissions } = film;
  const terms = [
    !permissions.allowsAds && t('watch.films.termNoAds'),
    !permissions.allowsPaywall && t('watch.films.termNoPaywall'),
    !permissions.allowsPromotion && t('watch.films.termNoPromotion'),
    !permissions.allowsDerivatives && t('watch.films.termWhole'),
    permissions.requiresShareAlike && t('watch.films.termShareAlike'),
  ].filter(Boolean);
  return (
    <Dialog open onClose={onClose} title={t('watch.films.about')} label={film.title}>
      <View className="gap-3">
        <Text accessibilityRole="header" className="text-lg font-bold text-foreground">
          {film.title}
        </Text>
        <Text className="text-sm text-muted-foreground">{filmDetailsLine(film, t)}</Text>
        <Text className="text-base text-foreground">{film.attribution}</Text>
        <CreditLink
          url={film.license.url}
          label={t('watch.films.license', { name: film.license.name })}
        />
        <TitleLogoCredit film={film} />
        {!!terms.length && (
          <View className="gap-2">
            <Text accessibilityRole="header" className="text-base font-semibold text-foreground">
              {t('watch.films.termsHeading')}
            </Text>
            {terms.map(
              (term) =>
                term && (
                  <Text key={term} className="text-sm text-muted-foreground">
                    {term}
                  </Text>
                ),
            )}
          </View>
        )}
        <Credits title={t('watch.films.audio')} tracks={film.audioTracks} />
        <Credits title={t('watch.films.subtitles')} tracks={film.subtitles} />
        <CreditLink url={film.sourceUrl} label={t('watch.films.source')} />
      </View>
    </Dialog>
  );
}

function MoreLikeThis({ film }: { film: CatalogFilmDetail }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const catalog = useWatchCatalog(true);
  const width = useWindowDimensions().width;
  const films = useMemo(() => relatedFilms(catalog.data, film), [catalog.data, film]);
  return (
    <WatchShelf
      title={t('watch.films.moreLikeThis')}
      width={width >= 620 ? 300 : 156}
      mediaAspectRatio={width >= 620 ? 16 / 9 : 2 / 3}
      inset={16}
    >
      {films.map((item) => (
        <FilmCard film={item} key={item.id} portrait={width < 620} seed={user?.id} details />
      ))}
    </WatchShelf>
  );
}

/** Let long translations and large type grow the banner instead of covering
 * the actions. Narrow panels keep the synopsis below the picture. */
function FilmDetailPreview({
  film,
  seed,
  language,
  children,
}: {
  film: CatalogFilmDetail;
  seed?: string;
  language: string;
  children: ReactNode;
}) {
  const { width: measured, onLayout } = useContainerWidth();
  const viewport = useWindowDimensions();
  const insets = useScreenInsets();
  const width = measured || viewport.width;
  const wide = width >= 620;
  const original = keepOriginal(film);
  const overlay = wide && !original;
  const maxHeight = wide ? 560 : 380;
  const visibleHeight = viewport.height - (insets?.top ?? 0) - (insets?.bottom ?? 0);
  const minHeight = wide
    ? Math.min(maxHeight, Math.max(520, width / 2.1), Math.max(260, visibleHeight))
    : Math.min(maxHeight, Math.max(260, width / 1.32));
  const heading = <FilmHeading film={film} logo={filmLogo(film, language)} mode="detail" />;
  const information = (
    <View className="w-full gap-3" style={{ maxWidth: 520, paddingHorizontal: wide ? 32 : 16 }}>
      {(overlay || original) && heading}
      {children}
    </View>
  );
  const still = original ? filmArtwork(film, 'landscape') : undefined;
  const ratio = still?.width && still.height ? still.width / still.height : 16 / 9;
  return (
    <View testID="watch-film-detail-preview" onLayout={onLayout} className="w-full gap-4">
      <View
        className="w-full justify-end overflow-hidden bg-black"
        style={
          original
            ? { aspectRatio: ratio, maxHeight }
            : { minHeight, paddingTop: 72, paddingBottom: 16 }
        }
      >
        <FilmArt film={film} seed={seed} detail />
        {!original && (
          <>
            <FilmHeroShade compact={!wide} />
            {overlay ? information : <View className="px-4">{heading}</View>}
          </>
        )}
      </View>
      {!overlay && information}
    </View>
  );
}

export interface FilmPageProps {
  id: string;
  actions?: ReactNode;
  resumePosition?: number;
  details: boolean;
  startAt?: number;
  supervised: boolean;
}

export default function WatchFilm({
  id,
  actions,
  resumePosition,
  startAt,
  details,
  supervised,
}: FilmPageProps) {
  const { t, i18n } = useTranslation();
  const { user, isAuthResolved, canUsePrivateApi } = useAuth();
  const router = useRouter();
  const focused = useIsFocused();
  const language = i18n.resolvedLanguage || i18n.language;
  const languages = useTrendsStore((state) => state.readerLanguages);
  const [about, setAbout] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const query = useQuery({
    queryKey: viewerQueryKeys.watchFilm(user?.id, id, language),
    queryFn: ({ signal }) => readFilm(id, language, user?.id, signal),
    enabled: isAuthResolved && !!id,
    // A warm detail may have been authorized in another country or before an age change.
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const film = query.data?.kind === 'film' ? query.data.film : undefined;
  const reader = canUsePrivateApi ? user?.id : undefined;
  const client = useQueryClient();
  const readPosition =
    !!reader && film?.id === id && startAt === undefined && resumePosition === undefined;
  const position = useQuery({
    queryKey: viewerQueryKeys.watchPosition(reader, id),
    queryFn: ({ signal }) => readWatchPosition(id, signal),
    enabled: readPosition,
    staleTime: 60_000,
    retry: false,
  });
  const duration = film && (film.video.durationSec || film.runtimeMinutes * 60);
  // Only fall back to a hydrated post when the reader has not removed
  // this title or cleared the history since that post was loaded.
  const mayResumePost =
    reader &&
    position.data === undefined &&
    !client.getQueryData(viewerQueryKeys.watchHistoryCleared(reader));
  const resume = resumePoint(
    position.data?.mediaIndex === 0
      ? position.data.position
      : mayResumePost
        ? resumePosition
        : undefined,
    duration,
  );
  const media = useMemo(
    () =>
      film
        ? {
            ...filmMedia(
              film,
              t('watch.films.skipIntro'),
              languages.length ? languages : [language],
            ),
            history: reader
              ? { postId: film.id, mediaIndex: 0, viewerId: reader, resume, duration }
              : undefined,
          }
        : undefined,
    [film, t, reader, resume, duration, languages, language],
  );
  const preview = details && startAt === undefined && !film?.sensitiveContent;
  const concealed = !!film?.sensitiveContent && !revealed;
  if (!isAuthResolved || query.isPending || (!preview && readPosition && position.isPending))
    return <WatchVideoSkeleton showDetails />;
  if (query.isError || !film || !film.video.hlsUrl) {
    const label = t(
      query.isError
        ? 'videos.load_failed'
        : query.data?.kind === 'blocked'
          ? 'watch.films.blocked'
          : 'watch.films.missing',
    );
    return (
      <View className="items-center gap-3 px-6 pb-6 pt-20">
        <SEO robots="noindex,nofollow" title={label} />
        <Text className="text-center text-muted-foreground">{label}</Text>
        {query.isError && <Button onPress={() => void query.refetch()}>{t('common.retry')}</Button>}
      </View>
    );
  }
  if (film.id !== id) return <Redirect href={filmTarget(film.id, startAt, preview)} />;
  const controls = (
    <View className="flex-row flex-wrap items-center gap-2">
      {preview && (
        <Button
          leadingIcon={OxyPlayFill}
          colors={playColors}
          onPress={() => router.push(filmTarget(film.id))}
        >
          {t(resume ? 'watch.films.resume' : 'watch.films.play')}
        </Button>
      )}
      {!preview && !concealed && <WatchCaptionsToggle captions={media?.captions} />}
      <Button appearance="subtle" onPress={() => setAbout(true)}>
        {t('watch.films.about')}
      </Button>
      <FilmShare film={film} />
    </View>
  );
  const information = (
    <>
      <Text className="text-sm font-medium text-muted-foreground">{filmDetailsLine(film, t)}</Text>
      <CreditLine text={film.rightsHolder} license={film.license} />
      <TitleLogoCredit film={film} />
      {/* Under the player the controls come first: a phone's visitor met the
          synopsis there, and Subtitles behind the sign-in invitation. */}
      {!preview && controls}
      {!!film.synopsis && (
        <Text className="text-base text-foreground leading-6">{film.synopsis}</Text>
      )}
      {!!film.director && (
        <Text className="text-sm text-muted-foreground">
          {t('watch.films.directedBy', { name: film.director })}
        </Text>
      )}
      {preview && controls}
    </>
  );
  return (
    <View testID="watch-film-screen" className="gap-4 pb-8">
      <SEO
        title={`${film.title} (${film.year})`}
        url={webUrl(watchAddress(film.id))}
        image={!film.sensitiveContent ? film.backdrop?.url : undefined}
        description={film.synopsis}
        robots="index,follow"
      />
      {preview ? (
        <FilmDetailPreview film={film} seed={user?.id} language={language}>
          {information}
        </FilmDetailPreview>
      ) : (
        <WatchPlayerSurface
          video={{
            post: { id: film.id },
            mediaIndex: 0,
            source: film.video.hlsUrl,
            poster: film.video.posterUrl,
            startAt,
            media,
          }}
          focused={focused}
          dockable={false}
          concealed={concealed}
          canContinue={!supervised && !film.sensitiveContent}
        >
          {concealed && (
            <View className="items-center justify-center gap-2 px-4">
              <Text className="text-center font-bold text-white">
                {t('watch.films.graphicContent', { age: film.ageRating || '18' })}
              </Text>
              <Text className="text-center text-sm text-white">
                {t('watch.films.graphicContentAsk')}
              </Text>
              <Button
                leadingIcon={OxyPlayFill}
                colors={playColors}
                onPress={() => setRevealed(true)}
              >
                {t('watch.films.play')}
              </Button>
            </View>
          )}
        </WatchPlayerSurface>
      )}
      {!preview && (
        <View className="gap-3 px-4">
          <Text accessibilityRole="header" className="text-2xl font-bold text-foreground">
            {film.title}
          </Text>
          {information}
          {!concealed && actions}
        </View>
      )}
      {preview && <MoreLikeThis film={film} />}
      {about && <FilmAbout film={film} onClose={() => setAbout(false)} />}
    </View>
  );
}
