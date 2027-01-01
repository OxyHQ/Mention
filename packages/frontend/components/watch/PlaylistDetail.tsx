import { useMemo } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { WATCH_LATER_PLAYLIST_ID } from '@mention/shared-types/watch';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { OxyPlayFill } from '@oxy.so/bloom/icons/OxyPlayFill';
import { RiShuffleLine } from '@oxy.so/bloom/icons/RiShuffleLine';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { SignInRequired } from '@/components/common/SignInRequired';
import { EmptyState } from '@/components/common/EmptyState';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import { VideoPreviewCard, VideoPreviewGrid } from '@/components/videos/VideoPreviewCard';
import {
  playlistNote,
  playlistTarget,
  playlistTitle,
  playlistVideos,
  usePlaylist,
} from '@/components/watch/playlists';
import { validPlaylistId } from '@/components/watch/watchRoutes';
import { SEO } from '@/components/SEO';
import { useLocalSearchParams, useRouter } from '@/lib/navigation/router';
import { normalizeApiError } from '@/utils/apiError';

function Playlist({ id }: { id: string }) {
  const { user, oxyServices } = useAuth();
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const client = useQueryClient();
  const query = usePlaylist(id);
  const playlist = query.data?.pages[0]?.playlist;
  const videos = useMemo(
    () => playlistVideos(query.data?.pages ?? [], oxyServices),
    [query.data, oxyServices],
  );
  if (query.isPending && validPlaylistId(id)) return <ListSkeleton />;
  if (!playlist || (query.isError && !query.isFetchNextPageError)) {
    const status = normalizeApiError(query.error).status;
    const retryable =
      query.isError && (!status || status >= 500 || status === 429 || status === 408);
    return retryable ? (
      <View className="items-center gap-3 p-5">
        <Text accessibilityRole="alert" className="text-muted-foreground">
          {t('videos.load_failed')}
        </Text>
        <Button onPress={() => void query.refetch()}>{t('common.retry')}</Button>
      </View>
    ) : (
      <EmptyState
        title={t('watch.playlist.unavailable')}
        subtitle={t('watch.playlist.unavailableDetail')}
      />
    );
  }
  const title = playlistTitle(t, playlist);
  const play = (shuffle: boolean) => {
    if (shuffle) client.removeQueries({ queryKey: viewerQueryKeys.playlistOrder(user?.id, id) });
    const video = videos[shuffle ? Math.floor(Math.random() * videos.length) : 0];
    if (video) router.push(playlistTarget(video, id, shuffle));
  };
  const cards = videos.map((video) => (
    <VideoPreviewCard
      key={video.post.id}
      video={video}
      destination={playlistTarget(video, id)}
      locale={i18n.resolvedLanguage || i18n.language}
      t={t}
      position={video.resume}
    />
  ));
  return (
    <View testID="playlist-content" className="gap-4 px-3 py-4">
      <SEO
        title={title}
        robots={playlist.visibility === 'public' ? 'index,follow' : 'noindex,nofollow'}
      />
      <View className="gap-1 px-1">
        <Text accessibilityRole="header" className="text-2xl font-bold text-foreground">
          {title}
        </Text>
        <Text className="text-sm text-muted-foreground">
          {playlistNote(t, playlist, playlist.ownerId === user?.id)}
        </Text>
        {playlist.description ? (
          <Text className="text-base text-foreground">{playlist.description}</Text>
        ) : null}
      </View>
      {videos.length > 0 ? (
        <>
          <View className="flex-row flex-wrap gap-2">
            <Button leadingIcon={OxyPlayFill} onPress={() => play(false)}>
              {t('watch.playlist.playAll')}
            </Button>
            {videos.length > 1 && (
              <Button leadingIcon={RiShuffleLine} appearance="outline" onPress={() => play(true)}>
                {t('watch.playlist.shuffle')}
              </Button>
            )}
          </View>
          <VideoPreviewGrid cards={cards} columns={2} />
        </>
      ) : !query.hasNextPage ? (
        <EmptyState title={t('watch.playlist.empty')} />
      ) : null}
      {query.hasNextPage && (
        <Button
          appearance="outline"
          disabled={query.isFetchingNextPage}
          onPress={() => void query.fetchNextPage()}
        >
          {t(query.isFetchNextPageError ? 'common.retry' : 'common.loadMore')}
        </Button>
      )}
    </View>
  );
}

export default function PlaylistRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const later = id === WATCH_LATER_PLAYLIST_ID;
  const content = (
    <ScreenScrollView>
      <Playlist id={id} />
    </ScreenScrollView>
  );
  return (
    <Screen
      scroll="auto"
      header={
        <PageHeader
          title={t(later ? 'watch.watchLater' : 'watch.playlist.title')}
          backLabel={t('common.back')}
        />
      }
    >
      {later ? (
        <SignInRequired label={t('watch.watchLater')} description={t('lists.signInRequired')}>
          {content}
        </SignInRequired>
      ) : (
        content
      )}
    </Screen>
  );
}
