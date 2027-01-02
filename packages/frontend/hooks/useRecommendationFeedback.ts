import type { HydratedPost } from '@mention/shared-types';
import { isRecommendationFeedSource } from '@mention/shared-types/mtn/feedDescriptor';
import { toast } from '@oxy.so/bloom/toast';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { currentReaderEpoch, setRecommendationFeedback } from '@/stores/readerStateStore';
import { authenticatedClient } from '@/utils/api';

interface FeedbackPage {
  items: { postId: string; saidAt: string; post?: HydratedPost }[];
  nextCursor?: string | null;
}

export function useFeedbackHistory(viewer?: string) {
  return useInfiniteQuery({
    queryKey: viewerQueryKeys.recommendationFeedback(viewer, 'mine'),
    enabled: !!viewer && viewer === currentAccountId(),
    initialPageParam: '',
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await authenticatedClient.get<FeedbackPage>('/posts/less-like-this/mine', {
        params: pageParam ? { cursor: pageParam } : undefined,
        signal,
      });
      return data;
    },
    getNextPageParam: (page) => page.nextCursor || undefined,
    retry: false,
  });
}

// The menu closes before its request finishes. Keep the write alive across
// unmounts, but never across a change of account (including a retained toast).
const pending = new Set<string>();

export function useRecommendationFeedback(viewer?: string, post?: HydratedPost, source?: string) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const epoch = currentReaderEpoch();
  const active = useCallback(
    () => !!viewer && viewer === currentAccountId() && epoch === currentReaderEpoch(),
    [viewer, epoch],
  );

  const eligible = !!(
    source &&
    isRecommendationFeedSource(source.split('|', 1)[0]) &&
    post?.id &&
    post.metadata?.visibility === 'public' &&
    post.user.id !== viewer &&
    !post.viewerState?.isOwner &&
    active()
  );
  // Only offer it when the server is actually applying feedback to ranking.
  // Previously recorded choices remain reversible even when it is switched off.
  const available = useQuery({
    queryKey: viewerQueryKeys.recommendationFeedback(viewer, 'availability'),
    enabled: eligible,
    queryFn: async ({ signal }) => {
      const { data } = await authenticatedClient.get<{ enabled: boolean }>(
        '/posts/less-like-this/availability',
        { signal },
      );
      return data.enabled === true;
    },
    staleTime: 60_000,
    retry: false,
  });

  const change = useCallback(
    async function change(id: string, from: string | null) {
      if (!id || !active()) return;
      const key = JSON.stringify([viewer, epoch, id]);
      if (pending.has(key)) return;
      pending.add(key);
      const controller = new AbortController();
      const { signal } = controller;
      const unsubscribe = subscribeAccount(() => {
        if (!active()) controller.abort();
      });
      try {
        const path = `/posts/${encodeURIComponent(id)}/less-like-this`;
        const { data } = from
          ? await authenticatedClient.post<{ recorded: boolean }>(path, undefined, { signal })
          : await authenticatedClient.delete<{ recorded: boolean }>(path, { signal });
        if (signal.aborted || !active()) return;
        if (data.recorded !== !!from) throw new Error('Unconfirmed recommendation feedback');
        setRecommendationFeedback(id, from);
        void client.invalidateQueries({
          queryKey: viewerQueryKeys.recommendationFeedback(viewer, 'mine'),
        });
        if (from) {
          toast(t('postActions.lessLikeThisDone'), {
            type: 'success',
            duration: 7000,
            action: {
              label: t('postActions.lessLikeThisUndo'),
              onClick: () => void change(id, null),
            },
          });
        } else {
          toast(t('postActions.lessLikeThisUndone'), { type: 'success' });
        }
      } catch {
        if (!signal.aborted && active()) {
          toast(t(from ? 'postActions.lessLikeThisFailed' : 'postActions.lessLikeThisUndoFailed'), {
            type: 'error',
          });
        }
      } finally {
        pending.delete(key);
        unsubscribe();
      }
    },
    [active, client, epoch, t, viewer],
  );

  const postId = post?.id;
  const showLess = useCallback(() => {
    if (postId && source) return change(postId, source);
  }, [postId, source, change]);

  return {
    showLess: eligible && available.isSuccess && available.data ? showLess : undefined,
    undo: (postId: string) => change(postId, null),
  };
}
