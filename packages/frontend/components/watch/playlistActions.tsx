import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import type { Playlist } from '@mention/shared-types/watch';
import { RiArrowDownLine } from '@oxy.so/bloom/icons/RiArrowDownLine';
import { RiArrowUpLine } from '@oxy.so/bloom/icons/RiArrowUpLine';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { toast } from '@oxy.so/bloom/toast';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import type { ActionMenuAction } from '@/components/common/actionMenuGroups';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { useFocusEffect, useRouter } from '@/lib/navigation/router';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { confirmDialog } from '@/utils/alerts';
import { editPlaylist, ownsPlaylist, type PlaylistEdit } from './playlistEdits';
import { playlistTitle, watchSaveSession } from './playlists';

export function usePlaylistActions(
  viewer: string | undefined,
  id: string,
  playlist: Playlist | undefined,
) {
  const { t } = useTranslation();
  const router = useRouter();
  const client = useQueryClient();
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
      };
    }, []),
  );
  const { capture } = usePublicationContinuation(() => focused.current);
  const owner = playlist && ownsPlaylist(viewer, id, playlist) ? viewer : undefined;
  const mutationKey = viewerQueryKeys.playlist(viewer, playlist?.id ?? id);
  const busy = useIsMutating({ mutationKey }) > 0;
  const mutation = useMutation({
    mutationKey,
    mutationFn: async (action: PlaylistEdit) =>
      owner ? editPlaylist(client, owner, id, action) : undefined,
    networkMode: 'always',
    retry: false,
    gcTime: 0,
  });

  async function save(action: PlaylistEdit) {
    const active = capture();
    if (!owner || !active || client.isMutating({ mutationKey })) return;
    const result = await mutation.mutateAsync(action);
    if (!active() || !result) return;
    if (result === 'failed') {
      if (action.type !== 'edit') toast(t('watch.playlist.failed'), { type: 'error' });
      return;
    }
    if (action.type === 'delete') {
      if (router.canGoBack()) router.back();
      else router.replace('/watch');
    }
    return true;
  }

  async function removePlaylist() {
    if (!owner || playlist?.kind !== 'playlist' || busy) return;
    const active = capture();
    const session = active && watchSaveSession(owner);
    if (!session) return;
    try {
      const confirmed = await confirmDialog({
        signal: session.signal,
        title: t('watch.playlist.deleteTitle'),
        message: t('watch.playlist.deleteMessage'),
        cancelText: t('common.cancel'),
        okText: t('common.delete'),
        destructive: true,
      });
      if (confirmed && active() && !session.signal.aborted) await save({ type: 'delete' });
    } finally {
      session.onClosed();
    }
  }

  function openMenu(label: string, postId: string, previous?: string, next?: string) {
    if (!owner || !playlist || busy) return;
    const active = capture();
    const session = active && watchSaveSession(owner);
    if (!session) return;
    const choose = (action: PlaylistEdit) => {
      if (active() && !session.signal.aborted) void save(action);
    };
    const moves: ActionMenuAction[] = [];
    if (previous)
      moves.push({
        label: t('watch.playlist.moveUp'),
        icon: <RiArrowUpLine size="lg" />,
        onPress: () => choose({ type: 'move', postId, neighbor: previous, by: -1 }),
      });
    if (next)
      moves.push({
        label: t('watch.playlist.moveDown'),
        icon: <RiArrowDownLine size="lg" />,
        onPress: () => choose({ type: 'move', postId, neighbor: next, by: 1 }),
      });
    void showCancelableActionMenu({
      ...session,
      label,
      groups: [
        moves,
        [
          {
            label: t('watch.playlist.remove', { name: playlistTitle(t, playlist) }),
            color: 'destructive',
            icon: <RiDeleteBinLine size="lg" />,
            onPress: () => choose({ type: 'remove', postId }),
          },
        ],
      ],
    });
  }

  return {
    owner,
    busy,
    save,
    removePlaylist,
    openMenu,
    pending: mutation.isPending ? mutation.variables : undefined,
    editFailed: mutation.data === 'failed' && mutation.variables?.type === 'edit',
    clearError: mutation.reset,
  };
}
