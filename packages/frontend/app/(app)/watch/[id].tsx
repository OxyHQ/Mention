import { useEffect, useMemo, Suspense } from 'react';
import { isFilmSlug } from '@mention/shared-types/film';
import { Text, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { useDeckAvailable } from '@/components/deck/useDeckAvailable';
import { useDeckSettings } from '@/components/deck/deckSettings';
import { WatchVideoSkeleton } from '@/components/loading/ContentSkeleton';
import {
  VideoRecommendations,
  usePublishVideoSuggestions,
} from '@/components/videos/VideoSuggestions';
import { WatchPlayerSurface } from '@/components/videos/WatchPlayerSurface';
import { WatchVideoDetails } from '@/components/videos/WatchVideoDetails';
import { watchVideo } from '@/components/videos/watchVideo';
import { createWatchClock, postMedia } from '@/components/videos/watchMedia';
import {
  WATCH_RAIL_FROM,
  watchNumber,
  watchAddress,
  validPlaylistId,
} from '@/components/watch/watchRoutes';
import { LazyPlaylistQueue, LazyWatchFilm } from '@/components/watch/WatchBrowseRoute';
import { useKnownWatchFilm } from '@/components/watch/watchFilmIds';
import { SEO } from '@/components/SEO';
import { webUrl } from '@/utils/webUrl';
import { videoTitleText } from '@/components/videos/videoMetadata';
import {
  concealVideo,
  revealVideo,
  useRevealedVideos,
  videoConsentKey,
  videoContentWarning,
} from '@/components/videos/videoWarning';
import { usePostReadAccess } from '@/hooks/usePostReadAccess';
import { useIsFocused, useLocalSearchParams, useRouter } from '@/lib/navigation/router';
import { useOptionalPanelRouter } from '@oxy.so/bloom/panel-routing';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { usePostsStore } from '@/stores/postsStore';
import { classifyFeedFailure, isRetryableFeedFailure } from '@/utils/feedRetry';

export default function WatchRoute() {
  const {
    id,
    mediaIndex,
    t: time,
    mode,
    list,
    shuffle,
  } = useLocalSearchParams<{
    id: string;
    mediaIndex?: string;
    t?: string;
    mode?: string;
    list?: string;
    shuffle?: string;
  }>();
  const slug = !!id && isFilmSlug(id);
  const knownFilm = useKnownWatchFilm(id);
  const startAt = watchNumber(time);
  const { t, i18n } = useTranslation();
  const { user, oxyServices, isAuthResolved, canUsePrivateApi } = useAuth();
  const router = useRouter();
  const focused = useIsFocused();
  const access = usePostReadAccess(slug ? '' : (id ?? ''));
  const getPostById = usePostsStore((state) => state.getPostById);
  const width = useWindowDimensions().width;
  // The suggestions rail exists only in the standard shell: Deck hides it, and a
  // Deck column never has one.
  const inDeckColumn = Boolean(useOptionalPanelRouter());
  const deckEnabled = useDeckSettings((state) => state.deckEnabled);
  const deckAvailable = useDeckAvailable();
  const inDeck = inDeckColumn || (deckEnabled && deckAvailable);
  const hasSidebar = width >= WATCH_RAIL_FROM && !inDeck;
  const postRead = useQuery({
    queryKey: viewerQueryKeys.watchVideo(user?.id, id, i18n.resolvedLanguage),
    enabled: isAuthResolved && !slug && access.allowed && Boolean(id),
    queryFn: () => getPostById(id),
    // A read already tries the feed item and its post fallback. Let the
    // viewer retry transient failures without replaying both behind the scenes.
    retry: false,
  });
  const retryable = postRead.isError && isRetryableFeedFailure(classifyFeedFailure(postRead.error));
  // A fresh rejection must also hide any stale video retained by the query.
  const post = access.allowed && (!postRead.isError || retryable) ? postRead.data : undefined;
  const requestedIndex = watchNumber(mediaIndex);
  // The catalog's own read checks country and age. It needn't wait for the
  // social actions, but a denied or supervised post read still wins.
  const film =
    slug ||
    Boolean(post?.film) ||
    (knownFilm && access.allowed && (!postRead.isError || retryable));
  const video = useMemo(
    () =>
      post && !film && (mediaIndex === undefined || requestedIndex !== undefined)
        ? watchVideo(post, oxyServices, requestedIndex)
        : null,
    [post, film, mediaIndex, requestedIndex, oxyServices],
  );
  const consent = videoConsentKey(id ?? '', user?.id);
  const playlist = !access.supervised && validPlaylistId(list) ? list : undefined;
  const playlistKey = playlist ? JSON.stringify([playlist, shuffle === '1', id]) : undefined;
  const queueKey = playlistKey ? videoConsentKey(playlistKey, user?.id) : consent;
  const reader = canUsePrivateApi ? user?.id : undefined;
  const media = useMemo(() => {
    if (!video || !post) return;
    const state = post.viewerState;
    return {
      ...postMedia(video, access.supervised ? undefined : queueKey),
      clock: createWatchClock(video.mediaIndex),
      queue: playlist ? { list: playlist, shuffle: shuffle === '1' } : undefined,
      history: reader
        ? {
            postId: video.post.id,
            mediaIndex: video.mediaIndex,
            viewerId: reader,
            duration: video.duration,
            resume:
              (state.resumeMediaIndex ?? 0) === video.mediaIndex ? state.resumePosition : undefined,
          }
        : undefined,
    };
  }, [post, video, queueKey, access.supervised, reader, playlist, shuffle]);
  usePublishVideoSuggestions(video ? post : undefined, hasSidebar && focused);
  const revealed = useRevealedVideos((state) => state.ids.has(consent));
  // Consent lasts as long as this page, for this viewer.
  useEffect(() => () => concealVideo(consent), [consent]);
  const warning = videoContentWarning(post);
  const pending = Boolean(id) && !access.failed && (!access.allowed || postRead.isPending);
  const concealed = Boolean(post && (post.metadata.isSensitive || warning) && !revealed);

  return (
    <Screen
      active={focused}
      colorPreset="mono"
      style={{ backgroundColor: '#000' }}
      scroll="auto"
      testID="watch-video-screen"
      headerPlacement="overlay"
      header={
        <PageHeader
          title={t(film ? 'watch.films.title' : 'videos.reel')}
          headingLevel={film ? 2 : 1}
          presentation="floating"
          tone="onImage"
          titleReveal="onScroll"
          scrimColor="#000000"
          onBack={() => (router.canGoBack() ? router.back() : router.replace('/watch'))}
        />
      }
    >
      <ScreenScrollView>
        {film ? (
          <Suspense fallback={<WatchVideoSkeleton showDetails />}>
            <LazyWatchFilm
              key={`${user?.id}:${id}`}
              id={id}
              actions={post && <WatchVideoDetails post={post} actionsOnly />}
              resumePosition={
                (post?.viewerState.resumeMediaIndex ?? 0) === 0
                  ? post?.viewerState.resumePosition
                  : undefined
              }
              startAt={startAt}
              details={mode === 'details'}
              supervised={access.supervised}
            />
          </Suspense>
        ) : video && post ? (
          <View className="w-full min-w-0 gap-4 pb-8">
            <SEO
              title={
                concealed
                  ? t('watch.title')
                  : videoTitleText(post.content.title) || t('watch.title')
              }
              url={webUrl(watchAddress(id, requestedIndex))}
              image={concealed ? undefined : video.poster}
            />
            <WatchPlayerSurface
              video={{ ...video, startAt, media }}
              focused={focused}
              dockable={hasSidebar}
              concealed={concealed}
              canContinue={
                !access.supervised &&
                !post.metadata.isSensitive &&
                !post.metadata.spoilerText &&
                !post.metadata.recipients?.length &&
                !('visibility' in post.metadata && post.metadata.visibility !== 'public')
              }
            >
              {concealed ? (
                <View className="h-full w-full items-center justify-center gap-3 px-6">
                  {warning ? (
                    <Text className="text-center text-sm font-semibold text-white">{warning}</Text>
                  ) : null}
                  <Button onPress={() => revealVideo(consent)}>
                    {t('post.sensitiveContentTap')}
                  </Button>
                </View>
              ) : null}
            </WatchPlayerSurface>
            <View className="gap-4 px-4">
              {playlist && playlistKey && focused && !concealed && (
                <Suspense fallback={null}>
                  <LazyPlaylistQueue
                    id={post.id}
                    list={playlist}
                    shuffle={shuffle === '1'}
                    queueKey={playlistKey}
                  />
                </Suspense>
              )}
              <WatchVideoDetails key={post.id} post={post} clock={media?.clock} />
              {!hasSidebar && (
                <VideoRecommendations current={post} columns={width >= 600 && !inDeck ? 3 : 2} />
              )}
            </View>
          </View>
        ) : pending ? (
          <WatchVideoSkeleton showDetails />
        ) : access.allowed && isAuthResolved && retryable ? (
          <View className="items-center gap-3 px-6 pb-6 pt-20">
            <Text accessibilityRole="alert" className="text-center text-muted-foreground">
              {t('videos.load_failed')}
            </Text>
            <Button disabled={postRead.isFetching} onPress={() => void postRead.refetch()}>
              {t('common.retry')}
            </Button>
          </View>
        ) : (
          <Text className="px-5 pb-5 pt-20 text-muted-foreground">{t('videos.unavailable')}</Text>
        )}
      </ScreenScrollView>
    </Screen>
  );
}
