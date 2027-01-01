import { OxyHeart } from '@oxy.so/bloom/icons/OxyHeart';
import { OxyHeartFill } from '@oxy.so/bloom/icons/OxyHeartFill';
import { OxyPushpin } from '@oxy.so/bloom/icons/OxyPushpin';
import { RiUnpinLine } from '@oxy.so/bloom/icons/RiUnpinLine';
import { toast } from '@oxy.so/bloom/toast';
import type { QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { currentReaderEpoch } from '@/stores/readerStateStore';
import { authenticatedClient } from '@/utils/api';
import { feedThreadParentId } from '@/utils/feedUtils';
import type { ReplyHighlight } from './replyThread';

// A pin occupies one slot on the parent. A heart belongs to just one reply.
const pending = new Set<string>();

interface ReplyMenu {
  reply?: ReplyHighlight;
  viewer?: string;
  canUsePrivateApi: boolean;
  queryClient: QueryClient;
  iconColor: string;
  t: TFunction;
}

export function replyHighlightActions({
  reply,
  viewer,
  canUsePrivateApi,
  queryClient,
  iconColor,
  t,
}: ReplyMenu) {
  if (!reply?.canManage || !canUsePrivateApi || !viewer || currentAccountId() !== viewer) return [];
  const { parentId, replyId, pinned, creatorHeart } = reply;
  const epoch = currentReaderEpoch();
  const inSession = () => currentAccountId() === viewer && currentReaderEpoch() === epoch;

  async function change(kind: 'pin' | 'heart') {
    const pin = kind === 'pin';
    const target = pin ? parentId : replyId;
    const key = JSON.stringify([viewer, kind, target]);
    if (!inSession() || pending.has(key)) return;
    pending.add(key);
    const controller = new AbortController();
    const { signal } = controller;
    const unsubscribe = subscribeAccount(() => {
      if (!inSession()) controller.abort();
    });
    try {
      const path = `/posts/${encodeURIComponent(target)}/${pin ? 'pin-reply' : 'creator-heart'}`;
      if (pin ? pinned : creatorHeart) {
        await authenticatedClient.delete(path, { signal });
      } else {
        await authenticatedClient.post(path, pin ? { replyId } : undefined, { signal });
      }
      if (signal.aborted || !inSession()) return;
      // Let the server put the pinned reply first in every sort order. The
      // shared post cache has no highlight flags and must stay that way.
      await queryClient.invalidateQueries({
        queryKey: viewerQueryKeys.feedsRoot(viewer),
        predicate: ({ queryKey }) => {
          const feed = viewerQueryKeys.feedIdentity(queryKey);
          return feed?.type === 'replies' && feedThreadParentId(feed.filters) === parentId;
        },
      });
    } catch {
      if (!signal.aborted && inSession()) {
        toast(t(pin ? 'watch.replies.pinFailed' : 'watch.replies.heartFailed'), { type: 'error' });
      }
    } finally {
      pending.delete(key);
      unsubscribe();
    }
  }

  const Pin = pinned ? RiUnpinLine : OxyPushpin;
  const Heart = creatorHeart ? OxyHeartFill : OxyHeart;
  return [
    {
      icon: <Pin width={20} height={20} fill={iconColor} />,
      label: t(pinned ? 'watch.replies.unpin' : 'watch.replies.pin'),
      onPress: () => change('pin'),
    },
    {
      icon: <Heart width={20} height={20} fill={iconColor} />,
      label: t(creatorHeart ? 'watch.replies.removeHeart' : 'watch.replies.heart'),
      onPress: () => change('heart'),
    },
  ];
}
