import { useEffect, useId, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  MAX_PLAYLIST_TITLE_LENGTH,
  WATCH_LATER_PLAYLIST_ID,
  type PlaylistVisibility,
  type Playlist,
} from '@mention/shared-types/watch';
import type { HydratedPost } from '@mention/shared-types';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { Checkbox } from '@oxy.so/bloom/checkbox';
import { RadioGroup } from '@/components/forms/RadioGroup';
import { useDialogHeader } from '@oxy.so/bloom/dialog';
import { OxyAdd } from '@oxy.so/bloom/icons/OxyAdd';
import { Loading } from '@oxy.so/bloom/loading';
import { TextField, TextFieldInput } from '@oxy.so/bloom/text-field';
import { toast } from '@oxy.so/bloom/toast';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { currentAccountId } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { usePostSelector } from '@/stores/postsStore';
import { playlistTitle, usePlaylistsContaining, useProfilePlaylists } from './playlists';
import { changePlaylist, type PlaylistChange } from './playlistSaves';

type Props = {
  viewer: string;
  post: HydratedPost;
  signal: AbortSignal;
  onBookmark: () => Promise<void>;
};

export default function SavePlaylistSheet(props: Props) {
  const { user, isAuthResolved, canUsePrivateApi } = useAuth();
  if (!isAuthResolved || !canUsePrivateApi || user?.id !== props.viewer || props.signal.aborted)
    return null;
  return <Picker {...props} />;
}

function Picker({ viewer, post, signal, onBookmark }: Props) {
  const { t } = useTranslation();
  const { capture } = usePublicationContinuation();
  const current = usePostSelector(post.id) ?? post;
  const client = useQueryClient();
  const membership = usePlaylistsContaining(viewer, post.id);
  const lists = useProfilePlaylists(viewer, true);
  const [creating, setCreating] = useState(false);
  const notice = useId();
  useEffect(
    () => () => {
      toast.dismiss(notice);
    },
    [notice],
  );
  const mutationKey = viewerQueryKeys.playlistsContaining(viewer, post.id);
  const busy = useIsMutating({ mutationKey }) > 0;
  const mutation = useMutation({
    mutationKey,
    mutationFn: async (change: PlaylistChange) =>
      signal.aborted ? undefined : changePlaylist(client, viewer, post.id, change),
    networkMode: 'always',
    retry: false,
  });

  const owned = new Map(
    lists.data?.pages.flatMap((page) =>
      page.playlists.filter((p) => p.ownerId === viewer).map((p) => [p.id, p] as const),
    ),
  );
  const later = [...owned.values()].find((p) => p.kind === 'watch_later');
  // Membership returns real ids. Only follow further pages automatically if a tick
  // could belong to Watch later. GET /playlists/watch-later would create it.
  const { hasNextPage, fetchNextPage, isFetching, isError } = lists;
  const resolving = !later && hasNextPage && membership.data?.some((id) => !owned.has(id));
  useEffect(() => {
    if (resolving && !isFetching && !isError) void fetchNextPage();
  }, [resolving, isFetching, isError, fetchNextPage]);

  useDialogHeader({
    title: t(creating ? 'watch.save.newPlaylist' : 'watch.save.title'),
    onBack: creating ? () => setCreating(false) : undefined,
  });

  async function save(change: PlaylistChange) {
    const active = capture();
    if (!active || signal.aborted || client.isMutating({ mutationKey })) return;
    const result = await mutation.mutateAsync(change);
    if (!result || !active() || signal.aborted) return;
    if (result.status !== 'createFailed') setCreating(false);
    const name = result.playlist && playlistTitle(t, result.playlist);
    const success = result.status === 'added' || result.status === 'removed';
    toast(t(`watch.save.${result.status}`, { name }), {
      id: notice,
      position: 'top-center',
      type: success ? 'success' : 'error',
    });
  }

  function row(id: string, name: string, visibility: PlaylistVisibility, savedId = id) {
    const pending = mutation.isPending && mutation.variables;
    const checked =
      pending && 'id' in pending && pending.id === id
        ? pending.checked
        : !!membership.data?.includes(savedId);
    const visibilityLabel = t(`watch.playlists.${visibility}`);
    return (
      <Checkbox
        key={id}
        label={name}
        description={visibilityLabel}
        accessibilityLabel={`${name}, ${visibilityLabel}`}
        checked={checked}
        disabled={busy}
        style={{ paddingVertical: 6 }}
        onCheckedChange={(value) => void save({ id, checked: value })}
      />
    );
  }

  if (creating) return <PlaylistFields busy={busy} save={save} cancel={() => setCreating(false)} />;
  return (
    <View testID="save-playlist-sheet" className="gap-2 px-5 pt-1 pb-5">
      {lists.isError || membership.isError ? (
        <>
          <Text accessibilityRole="alert" className="text-foreground">
            {t('watch.save.loadFailed')}
          </Text>
          <Button
            onPress={() => {
              if (membership.isError) void membership.refetch();
              if (lists.isFetchNextPageError) void fetchNextPage();
              else if (lists.isError) void lists.refetch();
            }}
          >
            {t('common.retry')}
          </Button>
        </>
      ) : lists.isPending || membership.isPending || resolving ? (
        <Loading accessibilityLabel={t('common.loading')} />
      ) : (
        <>
          {row(WATCH_LATER_PLAYLIST_ID, t('watch.watchLater'), 'private', later?.id)}
          {[...owned.values()].map((playlist) =>
            playlist.kind === 'playlist'
              ? row(playlist.id, playlist.title, playlist.visibility)
              : null,
          )}
          {hasNextPage && (
            <Button
              appearance="subtle"
              loading={lists.isFetchingNextPage}
              disabled={busy}
              onPress={() => void fetchNextPage()}
            >
              {t('common.loadMore')}
            </Button>
          )}
          <Button
            testID="save-new-playlist"
            leadingIcon={OxyAdd}
            appearance="outline"
            disabled={busy}
            onPress={() => {
              toast.dismiss(notice);
              setCreating(true);
            }}
          >
            {t('watch.save.newPlaylist')}
          </Button>
        </>
      )}
      <View className="mt-2 border-t border-border pt-4">
        <Checkbox
          label={t('screens.saved.title')}
          checked={!!current.viewerState.isSaved}
          onCheckedChange={() => {
            if (!signal.aborted && currentAccountId() === viewer) void onBookmark();
          }}
        />
      </View>
    </View>
  );
}

export function PlaylistFields({
  playlist,
  busy,
  save,
  cancel,
}: {
  busy: boolean;
  playlist?: Playlist;
  save: (change: { title: string; visibility: PlaylistVisibility }) => Promise<void>;
  cancel: () => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(playlist?.title ?? '');
  const [visibility, setVisibility] = useState<PlaylistVisibility>(
    playlist?.visibility ?? 'private',
  );
  const valid = !!title.trim() && title.length <= MAX_PLAYLIST_TITLE_LENGTH;
  const submit = () => {
    if (valid && !busy) void save({ title, visibility });
  };
  return (
    <View className={playlist ? 'gap-4' : 'gap-4 px-5 pt-2 pb-5'}>
      <TextField>
        <TextFieldInput
          label={t('watch.playlist.titleField')}
          value={title}
          onChangeText={setTitle}
          maxLength={MAX_PLAYLIST_TITLE_LENGTH}
          onSubmitEditing={submit}
          returnKeyType="done"
          editable={!busy}
          autoFocus
        />
      </TextField>
      <Text className="font-semibold text-muted-foreground">{t('watch.playlist.visibility')}</Text>
      <RadioGroup<PlaylistVisibility>
        variant="chip"
        appearance="solid"
        label={t('watch.playlist.visibility')}
        value={visibility}
        disabled={busy}
        onValueChange={setVisibility}
        options={(['private', 'unlisted', 'public'] as const).map((value) => ({
          value,
          label: t(`watch.playlists.${value}`),
        }))}
      />
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button appearance="subtle" disabled={busy} onPress={cancel}>
          {t('common.cancel')}
        </Button>
        <Button
          testID={playlist ? 'playlist-edit-save' : 'save-create'}
          disabled={!valid}
          loading={busy}
          onPress={submit}
        >
          {t(playlist ? 'common.save' : 'watch.save.create')}
        </Button>
      </View>
    </View>
  );
}
