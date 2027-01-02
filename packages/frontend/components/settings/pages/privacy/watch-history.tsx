import type { WatchHistoryEntry } from '@mention/shared-types/watch';
import { isClipsVideo } from '@mention/shared-types/videoKind';
import { Admonition } from '@oxy.so/bloom/admonition';
import { Button } from '@oxy.so/bloom/button';
import { OxyPauseFill } from '@oxy.so/bloom/icons/OxyPauseFill';
import { OxyPlayFill } from '@oxy.so/bloom/icons/OxyPlayFill';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { SettingsSection } from '@oxy.so/bloom/settings-modal';
import { useTheme } from '@oxy.so/bloom/theme';
import { toast } from '@oxy.so/bloom/toast';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';
import { settingsStyles } from '@/components/settings/settingsStyles';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import { boostDisclosure } from '@/components/Post/Boost/boostBalance';
import { VideoMetadataRow } from '@/components/videos/VideoMetadataRow';
import { EmptyState } from '@/components/common/EmptyState';
import VideoPosterCell from '@/components/common/VideoPosterCell';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import { videoTitleText } from '@/components/videos/videoMetadata';
import { isVideoWarned, videoContentWarning } from '@/components/videos/videoWarning';
import { ViewerResumeBar } from '@/components/videos/ViewerResumeBar';
import { watchHistorySettings } from '@/components/videos/watchHistory';
import { type VideoPreview, watchVideo } from '@/components/videos/watchVideo';
import { filmArtwork } from '@/components/watch/catalog';
import {
  editWatchHistory,
  type HistoryEdit,
  useWatchHistory,
} from '@/components/watch/useWatchHistory';
import { watchAddress } from '@/components/watch/watchRoutes';
import { useSettingsRouter } from '@/context/MentionSettingsContext';
import { currentAccountId } from '@/lib/accountScope';
import { clipAddress } from '@/lib/clipsDestination';
import { confirmDialog } from '@/utils/alerts';

function HistoryRow({
  entry,
  video,
  disabled,
  onRemove,
}: {
  entry: WatchHistoryEntry;
  video?: VideoPreview | null;
  disabled: boolean;
  onRemove: (title: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { colors } = useTheme();
  const router = useSettingsRouter();
  const { post, postId, film, mediaIndex, duration, position } = entry;
  const media = post && (post.content.media ?? post.attachments.media)?.[mediaIndex];
  const clip = !!media && isClipsVideo(media);
  const path = film
    ? watchAddress(film.id)
    : clip
      ? clipAddress(postId, mediaIndex)
      : watchAddress(postId, mediaIndex);
  const handle = post && getNormalizedUserHandle(post.user);
  const author =
    film?.series?.title ||
    film?.director ||
    post?.user.name?.displayName ||
    (handle ? `@${handle}` : '');
  const warned = post && isVideoWarned(post);
  const title = warned
    ? videoContentWarning(post) || t('videos.reel')
    : film?.title ||
      videoTitleText(post?.content.title) ||
      videoTitleText(post?.content.text) ||
      author ||
      t('videos.reel');
  const art = film && filmArtwork(film, 'landscape', user?.id);
  const poster = film ? art?.thumbUrl || art?.url : warned ? undefined : video?.poster;
  const length = duration ?? (film ? film.runtimeMinutes * 60 : video?.duration);
  return (
    <View className="flex-row items-center gap-2">
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={[
          title,
          author !== title && author,
          boostDisclosure(post, t, i18n.language)?.label,
        ]
          .filter(Boolean)
          .join(', ')}
        className="min-w-0 flex-1 flex-row items-center gap-3 rounded-xl py-1 hover:bg-muted focus-visible:bg-muted"
        onPress={() => router.push(path)}
      >
        <View className="overflow-hidden rounded-lg">
          <VideoPosterCell
            posterUri={poster}
            size={104}
            height={59}
            durationSec={length}
            placeholderColor={colors.textSecondary}
          />
          <ViewerResumeBar
            postId={postId}
            mediaIndex={mediaIndex}
            position={position}
            duration={length}
          />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <Text className="font-semibold text-foreground" numberOfLines={2}>
            {title}
          </Text>
          {!!author && author !== title && (
            <Text className="text-sm text-muted-foreground" numberOfLines={1}>
              {author}
            </Text>
          )}
          <VideoMetadataRow post={post} />
        </View>
      </Pressable>
      <Button
        iconOnly
        leadingIcon={RiDeleteBinLine}
        appearance="plain"
        tone="neutral"
        disabled={disabled}
        accessibilityLabel={`${t('watch.library.remove')}, ${title}`}
        onPress={() => onRemove(title)}
      />
    </View>
  );
}

function ReaderHistory({ viewerId }: { viewerId: string }) {
  const { t, i18n } = useTranslation();
  const { oxyServices } = useAuth();
  const client = useQueryClient();
  const history = useWatchHistory(viewerId, i18n.resolvedLanguage || i18n.language, true);
  const settings = useQuery({ ...watchHistorySettings(viewerId), refetchOnMount: 'always' });
  const paused = settings.data?.paused;
  const rows = useMemo(() => {
    const seen = new Set<string>();
    return (
      history.data?.pages.flatMap(({ items }) =>
        items.flatMap((entry) => {
          if (seen.has(entry.postId)) return [];
          const video = entry.post && watchVideo(entry.post, oxyServices, entry.mediaIndex);
          if (!entry.film && !video) return [];
          seen.add(entry.postId);
          return [{ entry, video }];
        }),
      ) ?? []
    );
  }, [history.data, oxyServices]);

  const edit = useMutation({
    retry: false,
    mutationFn: ({ request, title }: { request: HistoryEdit; title?: string }) =>
      editWatchHistory(client, viewerId, request, async (signal) => {
        if (request.type === 'pause' && !request.paused) return true;
        const remove = request.type === 'remove';
        const pause = request.type === 'pause';
        return confirmDialog({
          signal,
          title: t(
            remove
              ? 'watch.library.remove'
              : pause
                ? 'watch.library.pauseTitle'
                : 'watch.library.clearTitle',
          ),
          message: remove
            ? title
            : t(pause ? 'watch.library.pauseMessage' : 'watch.library.clearMessage'),
          okText: t(
            remove ? 'common.remove' : pause ? 'watch.library.pauseConfirm' : 'watch.library.clear',
          ),
          cancelText: t('common.cancel'),
          destructive: !pause,
        });
      }),
    onError: () => {
      if (currentAccountId() === viewerId) toast(t('watch.library.failed'), { type: 'error' });
    },
  });

  if (settings.isPending || history.isPending) return <ListSkeleton />;
  const failed = settings.isError || (history.isError && !history.isFetchNextPageError);
  const hasEntries = history.data?.pages.some((page) => page.items.length > 0);
  return (
    <View className="gap-4">
      {paused === true && <Admonition type="info">{t('watch.library.pausedNote')}</Admonition>}
      <View className="flex-row flex-wrap gap-2">
        {typeof paused === 'boolean' && (
          <Button
            size="sm"
            appearance="outline"
            tone="neutral"
            leadingIcon={paused ? OxyPlayFill : OxyPauseFill}
            disabled={edit.isPending}
            onPress={() => edit.mutate({ request: { type: 'pause', paused: !paused } })}
          >
            {t(paused ? 'watch.library.resume' : 'watch.library.pause')}
          </Button>
        )}
        {hasEntries && (
          <Button
            size="sm"
            appearance="outline"
            tone="neutral"
            leadingIcon={RiDeleteBinLine}
            disabled={edit.isPending}
            onPress={() => edit.mutate({ request: { type: 'clear' } })}
          >
            {t('watch.library.clearAll')}
          </Button>
        )}
      </View>
      {failed && (
        <EmptyState
          title={t('videos.load_failed')}
          error={{
            title: t('videos.load_failed'),
            message: t('common.tryAgain'),
            onRetry: async () => {
              if (settings.isError) await settings.refetch();
              if (history.isError) await history.refetch();
            },
          }}
        />
      )}
      {rows.length > 0 ? (
        <SettingsSection>
          {rows.map(({ entry, video }) => (
            <HistoryRow
              key={entry.postId}
              entry={entry}
              video={video}
              disabled={edit.isPending}
              onRemove={(title) =>
                edit.mutate({ request: { type: 'remove', postId: entry.postId }, title })
              }
            />
          ))}
        </SettingsSection>
      ) : !failed && !history.hasNextPage ? (
        <EmptyState
          title={t('watch.library.historyEmptyTitle')}
          subtitle={t('watch.library.historyEmpty')}
        />
      ) : null}
      {history.isFetchNextPageError && (
        <Text accessibilityRole="alert" className="text-muted-foreground">
          {t('videos.load_failed')}
        </Text>
      )}
      {history.hasNextPage && (
        <Button
          size="sm"
          appearance="subtle"
          tone="neutral"
          disabled={history.isFetching || edit.isPending}
          onPress={() => void history.fetchNextPage()}
        >
          {t(history.isFetchNextPageError ? 'common.retry' : 'common.loadMore')}
        </Button>
      )}
    </View>
  );
}

export default function WatchHistorySettings() {
  const { t } = useTranslation();
  const { user, canUsePrivateApi, isAuthResolved, isPrivateApiPending } = useAuth();
  if (!isAuthResolved || isPrivateApiPending) return <ListSkeleton />;
  if (!user?.id || !canUsePrivateApi) {
    return (
      <OxyAuthPrompt
        style={settingsStyles.authPrompt}
        label={t('settings.privacy.watchHistory')}
        description={t('watch.library.signedOut')}
      />
    );
  }
  return <ReaderHistory key={user.id} viewerId={user.id} />;
}
