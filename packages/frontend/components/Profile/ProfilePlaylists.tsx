import { useMemo } from 'react';
import { Text, View } from 'react-native';
import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import type { Playlist } from '@mention/shared-types/watch';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { RiPlayListLine } from '@oxy.so/bloom/icons/RiPlayListLine';
import { Link } from '@/lib/navigation/router';
import { LinkSurface } from '@/components/common/LinkSurface';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { feedService } from '@/services/feedService';
import { MediaGridSkeleton } from '@/components/loading/ContentSkeleton';
import { EmptyState } from '@/components/common/EmptyState';
import { VideoPreviewGrid } from '@/components/videos/VideoPreviewGrid';
import { isVideoWarned } from '@/components/videos/videoWarning';
import {
  playlistNote,
  playlistPath,
  playlistTitle,
  useProfilePlaylists,
} from '@/components/watch/playlists';

function PlaylistPage({ playlists, owned }: { playlists: Playlist[]; owned: boolean }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  // One public/reader-aware batch per page of at most twenty, independent of the
  // list request. A removed cover must not prevent a playlist from opening.
  const ids = useMemo(
    () => Array.from(new Set(playlists.flatMap((row) => row.coverPostId || []))),
    [playlists],
  );
  const covers = useQuery({
    queryKey: viewerQueryKeys.playlistCovers(user?.id, ids),
    queryFn: ({ signal }) => feedService.getPostsByIds(ids, signal),
    enabled: ids.length > 0,
    retry: false,
  });
  const cards = playlists.map((playlist) => {
    const post = covers.data?.find(({ id }) => id === playlist.coverPostId);
    const cover =
      post && !isVideoWarned(post)
        ? (post.content.media ?? post.attachments.media)?.find(
            (item) => item.type === 'video' && !item.gifLike,
          )
        : undefined;
    const source = cover?.posterUrl || cover?.thumbUrl;
    const title = playlistTitle(t, playlist);
    const note = playlistNote(t, playlist, owned);
    return (
      <Link
        key={playlist.id}
        asChild
        href={{ pathname: '/playlist/[id]', params: { id: playlistPath(playlist) } }}
      >
        <LinkSurface
          accessibilityRole="link"
          accessibilityLabel={`${title}, ${note}`}
          className="min-w-0 gap-1 rounded-xl p-1 hover:bg-muted"
        >
          <View className="aspect-video w-full items-center justify-center overflow-hidden rounded-xl bg-muted">
            {source ? (
              <Image source={source} contentFit="cover" style={{ width: '100%', height: '100%' }} />
            ) : (
              <RiPlayListLine size="lg" color="currentColor" />
            )}
            <View className="absolute bottom-2 end-2 flex-row items-center gap-1 rounded bg-black/80 px-1.5 py-0.5">
              <RiPlayListLine size="xs" color="white" />
              <Text className="text-xs text-white">{playlist.itemCount}</Text>
            </View>
          </View>
          <Text className="mt-1 text-sm font-semibold text-foreground" numberOfLines={2}>
            {title}
          </Text>
          <Text className="text-xs text-muted-foreground">{note}</Text>
        </LinkSurface>
      </Link>
    );
  });
  return <VideoPreviewGrid cards={cards} columns={2} />;
}

export default function ProfilePlaylists({ owner, own }: { owner: string; own: boolean }) {
  const { t } = useTranslation();
  const query = useProfilePlaylists(owner, own);
  const pages = useMemo(() => {
    const seen = new Set<string>();
    const entries =
      query.data?.pages
        .flatMap(({ playlists }) => playlists)
        .filter(({ id }) => {
          if (seen.has(id)) return false;
          seen.add(id);
          return true;
        }) ?? [];
    if (own)
      entries.sort((a, b) => Number(b.kind === 'watch_later') - Number(a.kind === 'watch_later'));
    const groups: Playlist[][] = [];
    for (let i = 0; i < entries.length; i += 20) groups.push(entries.slice(i, i + 20));
    return groups;
  }, [query.data, own]);
  if (query.isPending) return <MediaGridSkeleton />;
  if (query.isError && !query.isFetchNextPageError)
    return (
      <View className="items-center gap-3 p-5">
        <Text accessibilityRole="alert" className="text-muted-foreground">
          {t('videos.load_failed')}
        </Text>
        <Button onPress={() => void query.refetch()}>{t('common.retry')}</Button>
      </View>
    );
  if (!pages.length)
    return (
      <EmptyState
        title={t('profile.playlists.empty.title')}
        subtitle={t('profile.playlists.empty.subtitle')}
        sticker="profileVideos"
      />
    );
  return (
    <View className="gap-3 px-3 py-4">
      {pages.map((playlists) => (
        <PlaylistPage key={playlists[0].id} playlists={playlists} owned={own} />
      ))}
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
