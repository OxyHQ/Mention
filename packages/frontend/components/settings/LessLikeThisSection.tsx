import { useTranslation } from 'react-i18next';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from '@oxy.so/bloom/toast';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { useAuth } from '@oxy.so/services/ui/client';
import { EmptyState } from '@/components/common/EmptyState';
import { useLessLikeThisAvailable } from '@/hooks/useLessLikeThisAvailable';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { lessLikeThisService, type LessLikeThisEntry } from '@/services/lessLikeThisService';
import { isPostWarned, postContentWarning } from '@/utils/postWarning';

import { Button as LButton, Embed, Text, VStack, toElement } from '@oxy.so/bloom-language';
import { GroupedSection as LGroupedSection, GroupedSectionItem as LGroupedSectionItem } from '@oxy.so/bloom-language/containers';
import { SettingsSection as LSettingsSection } from '@oxy.so/bloom-language/settings';

/** Enough of a post to know it by. */
const EXCERPT_LENGTH = 100;

/**
 * Settings → For You: the posts the reader asked to see less of, each with an
 * undo. The toast's undo is gone in seconds and a tap shapes their feed for
 * months, so this is where a mistaken one is taken back. Nothing is drawn for a
 * reader who never said it.
 */
export function LessLikeThisSection() {
  const { t } = useTranslation();
  const { user, canUsePrivateApi } = useAuth();
  const viewerId = user?.id;
  const queryClient = useQueryClient();
  const queryKey = viewerQueryKeys.lessLikeThisList(viewerId);

  const { data, isError, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } =
    useInfiniteQuery({
      queryKey,
      queryFn: ({ pageParam }) => lessLikeThisService.list(pageParam),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page) => page.nextCursor,
      enabled: Boolean(viewerId) && canUsePrivateApi,
    });

  const undo = useMutation({
    mutationFn: (postId: string) => lessLikeThisService.takeBack(postId, viewerId),
    onSuccess: (undone) => {
      toast(t(undone ? 'postActions.lessLikeThisUndone' : 'postActions.lessLikeThisUndoFailed'), {
        type: undone ? 'success' : 'error',
      });
      if (undone) void queryClient.invalidateQueries({ queryKey });
    },
  });

  // A failed read is worth saying only where the feature is on. Switched off, or
  // for an account it is closed to, there is nothing here to miss.
  const offered = useLessLikeThisAvailable(isError);
  const entries = data?.pages.flatMap((page) => page.items) ?? [];
  const failed = isError && offered;
  if (!failed && entries.length === 0) return null;

  // A warned post's words stay covered here too: its warning stands in for them.
  const excerptOf = (post: LessLikeThisEntry['post']) =>
    isPostWarned(post)
      ? postContentWarning(post) || t('post.sensitiveContent')
      : post?.content?.text?.slice(0, EXCERPT_LENGTH) || undefined;

  const describe = (entry: LessLikeThisEntry) => {
    const author = entry.post?.user;
    const handle = author ? getNormalizedUserHandle(author) : undefined;
    return {
      title:
        author?.name?.displayName ??
        (handle ? `@${handle}` : t('feed.tuning.lessLikeThis.unavailable')),
      excerpt: excerptOf(entry.post),
    };
  };

  return toElement(LSettingsSection(t('feed.tuning.lessLikeThis.title'), LGroupedSection(Embed(failed && entries.length === 0 ? (
    toElement(VStack(Embed(<EmptyState
      title={t('feed.tuning.lessLikeThis.loadFailed')}
      error={{
        title: t('feed.tuning.lessLikeThis.loadFailed'),
        message: t('common.tryAgain'),
        onRetry: async () => {
          await refetch();
        },
      }}
    />)).padding('vertical', 'lg'))
  ) : (
    entries.map((entry) => {
      const { title, excerpt } = describe(entry);
      return toElement(LGroupedSectionItem(title).wrapControl().description(excerpt).trailing(LButton(Text(t('postActions.lessLikeThisUndo'))).size('sm').style('subtle').tint('neutral').disabled(undo.isPending).onPress(() => undo.mutate(entry.postId)).label(`${t('postActions.lessLikeThisUndo')} ${title}`)), entry.postId);
    })
  ))), hasNextPage ? VStack(LButton(Text(t('common.loadMore'))).size('sm').style('subtle').tint('neutral').disabled(isFetchingNextPage).onPress(() => void fetchNextPage()).label(t('common.loadMore'))).padding('vertical', 'sm').align('center') : null));
}
