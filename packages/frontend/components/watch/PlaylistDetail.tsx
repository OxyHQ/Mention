import { withChoices } from '@/components/forms/formChunks';
import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { WATCH_LATER_PLAYLIST_ID } from '@mention/shared-types/watch';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { Dialog } from '@oxy.so/bloom/dialog';
import { Loading } from '@oxy.so/bloom/loading';
import { OxyDotsHorizontal } from '@oxy.so/bloom/icons/OxyDotsHorizontal';
import { OxyEdit } from '@oxy.so/bloom/icons/OxyEdit';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { OxyPlayFill } from '@oxy.so/bloom/icons/OxyPlayFill';
import { RiShuffleLine } from '@oxy.so/bloom/icons/RiShuffleLine';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { SignInRequired } from '@/components/common/SignInRequired';
import { OwnedSurfaceContent } from '@/components/common/OwnedSurfaceContent';
import { EmptyState } from '@/components/common/EmptyState';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { videoTitleText } from '@/components/videos/videoMetadata';
import { isVideoWarned, videoContentWarning } from '@/components/videos/videoWarning';
import { VideoPreviewCard, VideoPreviewGrid } from '@/components/videos/VideoPreviewCard';
import {
  playlistNote,
  playlistTarget,
  playlistTitle,
  playlistVideos,
  usePlaylist,
  watchSaveSession,
} from '@/components/watch/playlists';
import { validPlaylistId } from '@/components/watch/watchRoutes';
import { SEO } from '@/components/SEO';
import { useLocalSearchParams, useRouter } from '@/lib/navigation/router';
import { normalizeApiError } from '@/utils/apiError';
import { usePlaylistActions } from './playlistActions';

// Keep the form on the same async edge as Save. The playlist itself is part of Watch browse.
const PlaylistFields = lazy(() =>
  withChoices(import('./SavePlaylistSheet')).then(({ PlaylistFields }) => ({
    default: PlaylistFields,
  })),
);

function Playlist({ id, viewer }: { id: string; viewer?: string }) {
  const { oxyServices } = useAuth();
  const [editor, setEditor] = useState<ReturnType<typeof watchSaveSession>>();
  useEffect(() => editor?.onClosed, [editor]);
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const client = useQueryClient();
  const query = usePlaylist(id);
  const playlist = query.data?.pages[0]?.playlist;
  const actions = usePlaylistActions(viewer, id, playlist);
  const { pending, owner, busy } = actions;
  const videos = useMemo(() => {
    const list = playlistVideos(query.data?.pages ?? [], oxyServices);
    // Preview a change only here. The shared queue keeps the last confirmed order.
    if (pending?.type === 'remove') return list.filter((video) => video.post.id !== pending.postId);
    if (pending?.type === 'move') {
      const from = list.findIndex((video) => video.post.id === pending.postId);
      const to = from + pending.by;
      if (from >= 0 && list[to]?.post.id === pending.neighbor)
        [list[from], list[to]] = [list[to], list[from]];
    }
    return list;
  }, [query.data, oxyServices, pending]);
  if (query.isPending && validPlaylistId(id)) return <ListSkeleton />;
  const privateList =
    playlist?.visibility === 'private' ||
    playlist?.kind === 'watch_later' ||
    id === WATCH_LATER_PLAYLIST_ID;
  if (!playlist || (privateList && !owner) || (query.isError && !query.isFetchNextPageError)) {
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
    if (shuffle) client.removeQueries({ queryKey: viewerQueryKeys.playlistOrder(viewer, id) });
    const video = videos[shuffle ? Math.floor(Math.random() * videos.length) : 0];
    if (video) router.push(playlistTarget(video, id, shuffle));
  };
  const editable = !!owner && playlist.kind === 'playlist';
  const cards = videos.map((video, index) => {
    const card = (
      <VideoPreviewCard
        key={video.post.id}
        video={video}
        destination={playlistTarget(video, id)}
        locale={i18n.resolvedLanguage || i18n.language}
        t={t}
        position={video.resume}
      />
    );
    if (!owner) return card;
    const { post } = video;
    const name = isVideoWarned(post)
      ? videoContentWarning(post)
      : videoTitleText(post.content.title) || videoTitleText(post.content.text);
    const label = `${t('common.options')}, ${name || t('videos.reel')}`;
    return (
      <View key={post.id}>
        {card}
        <View style={{ position: 'absolute', insetInlineStart: 10, top: 10 }}>
          <Button
            icon={OxyDotsHorizontal}
            accessibilityLabel={label}
            size="sm"
            tone="neutral"
            disabled={busy || query.isFetching}
            onPress={() =>
              actions.openMenu(
                label,
                post.id,
                videos[index - 1]?.post.id,
                videos[index + 1]?.post.id,
              )
            }
          />
        </View>
      </View>
    );
  });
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
        <Text className="text-sm text-muted-foreground">{playlistNote(t, playlist, !!owner)}</Text>
        {playlist.description ? (
          <Text className="text-base text-foreground">{playlist.description}</Text>
        ) : null}
      </View>
      {(videos.length > 0 || editable) && (
        <View className="flex-row flex-wrap items-center gap-2">
          {videos.length > 0 && (
            <Button leadingIcon={OxyPlayFill} onPress={() => play(false)}>
              {t('watch.playlist.playAll')}
            </Button>
          )}
          {videos.length > 1 && (
            <Button leadingIcon={RiShuffleLine} appearance="outline" onPress={() => play(true)}>
              {t('watch.playlist.shuffle')}
            </Button>
          )}
          {editable && (
            <View className="flex-row gap-2">
              <Button
                icon={OxyEdit}
                testID="playlist-edit"
                appearance="outline"
                tone="neutral"
                accessibilityLabel={t('watch.playlist.edit')}
                disabled={busy}
                onPress={() => {
                  actions.clearError();
                  setEditor(watchSaveSession(owner));
                }}
              />
              <Button
                icon={RiDeleteBinLine}
                testID="playlist-delete"
                appearance="outline"
                tone="danger"
                accessibilityLabel={t('watch.playlist.delete')}
                disabled={busy}
                onPress={() => void actions.removePlaylist()}
              />
            </View>
          )}
        </View>
      )}
      {videos.length > 0 ? (
        <VideoPreviewGrid cards={cards} columns={2} />
      ) : !query.hasNextPage ? (
        <EmptyState title={t('watch.playlist.empty')} />
      ) : null}
      {editable && editor && (
        <OwnedSurfaceContent signal={editor.signal}>
          <Dialog
            open
            title={t('watch.playlist.edit')}
            label={t('watch.playlist.edit')}
            onClose={() => setEditor(undefined)}
          >
            {actions.editFailed && (
              <Text accessibilityRole="alert" className="text-foreground">
                {t('watch.playlist.failed')}
              </Text>
            )}
            <Suspense fallback={<Loading accessibilityLabel={t('common.loading')} />}>
              <PlaylistFields
                playlist={playlist}
                busy={busy}
                cancel={() => setEditor(undefined)}
                save={async (fields) => {
                  if (!editor.signal.aborted && (await actions.save({ type: 'edit', ...fields })))
                    setEditor(undefined);
                }}
              />
            </Suspense>
          </Dialog>
        </OwnedSurfaceContent>
      )}
      {query.hasNextPage && (
        <Button
          appearance="outline"
          disabled={busy || query.isFetching}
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
  const { user, isAuthResolved, isAuthenticated, canUsePrivateApi } = useAuth();
  const active = useSyncExternalStore(subscribeAccount, currentAccountId, () => null);
  const viewer =
    isAuthResolved && isAuthenticated && canUsePrivateApi && user?.id === active
      ? user.id
      : undefined;
  const later = id === WATCH_LATER_PLAYLIST_ID;
  const content = (
    <ScreenScrollView>
      {isAuthResolved && (!isAuthenticated || viewer) ? (
        <Playlist key={`${viewer ?? ''}:${id}`} viewer={viewer} id={id} />
      ) : (
        <ListSkeleton />
      )}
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
