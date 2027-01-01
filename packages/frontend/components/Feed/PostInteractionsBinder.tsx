import { Suspense, useEffect, useMemo } from 'react';
import { LazyPostInsightsSheet as PostInsightsSheet } from '@/components/insights/LazyInsightsView';
import { useRouter } from '@/lib/navigation/router';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth } from '@oxy.so/services/ui/client';
import { presentSheet } from '@/utils/sheet';
import { useCommunityNoteHandlerContext } from '@/context/CommunityNoteHandlersContext';
import { createCommunityNoteSheets } from '@/components/CommunityNotes/useCommunityNoteSheets';
import { prefetchFeed } from '@/hooks/useFeedQuery';
import { pinnedPostQueryOptions } from '@/components/Profile/pinnedPostQuery';
import { useOpenInAllo } from '@/hooks/useOpenInAllo';
import { storyCreation } from '@/components/Stories/storyCreation';
import { useCanPost } from '@/hooks/useCanPost';
import { postPermalink } from '@/utils/postPermalink';
import { alloShareLinks } from '@/lib/alloLinks';
import { webUrl } from '@/utils/webUrl';
import {
  currentPost,
  usePostInteractionsBinding,
  type BoundPostCommands,
} from './postInteractions';

/**
 * Binds the service-backed post commands — send in Allo, sources, insights and
 * the community-note sheets — into the app's one
 * `PostInteractionsProvider` controller. Mount exactly once, inside the bottom
 * sheet provider: it resolves i18n, the viewer, router, the sheet, the
 * query client and the note handlers ONCE for the app, instead of once per
 * mounted feed row (issue #1103).
 */
export function PostInteractionsBinder() {
  const bind = usePostInteractionsBinding();
  const { t } = useTranslation();
  const { user, isAuthenticated, canUsePrivateApi } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const noteHandlers = useCommunityNoteHandlerContext();
  const openInAllo = useOpenInAllo();
  const canPost = useCanPost();
  const viewerId = user?.id;

  const commands = useMemo<BoundPostCommands>(() => {
    const noteSheets = createCommunityNoteSheets({ router, handlers: noteHandlers });
    const requireSession = () => {
      if (canUsePrivateApi) return true;
      toast(
        isAuthenticated
          ? t('postActions.sessionLoading', {
              defaultValue: 'Your session is loading. Try again in a moment.',
            })
          : t('postActions.signInRequired', { defaultValue: 'Sign in to interact with posts.' }),
        { id: 'post-session-required', type: 'info' },
      );
      return false;
    };

    return {
      requireSession,
      sendInAllo: (rendered, clipIndex) => {
        const post = currentPost(rendered);
        const send = () =>
          openInAllo(
            alloShareLinks(
              clipIndex === undefined
                ? postPermalink(post.id)
                : webUrl(`/clips/${encodeURIComponent(post.id)}/${clipIndex}`),
            ),
            t('postActions.allo.notInstalled', {
              defaultValue:
                'Allo is not installed. Get Allo to send this post, or continue on the web.',
            }),
          );
        if (
          storyCreation &&
          canUsePrivateApi &&
          viewerId &&
          canPost &&
          post.metadata?.visibility === 'public'
        ) {
          storyCreation.offerShare(viewerId, post, send);
        } else {
          send();
        }
      },
      prefetchProfile: (profileId) => {
        // Only for a resolved viewer: a read started while the session is
        // still landing would be cached under the wrong viewer's key.
        if (!profileId || (isAuthenticated && (!viewerId || !canUsePrivateApi))) return;
        void queryClient.prefetchQuery(pinnedPostQueryOptions(viewerId, profileId));
        prefetchFeed(queryClient, {
          type: 'posts',
          userId: profileId,
          viewerId: isAuthenticated ? viewerId : undefined,
        });
      },
      openInsights: (postId) => {
        void presentSheet((surface) => (
          <Suspense fallback={null}>
            <PostInsightsSheet postId={postId} onClose={() => surface.dismiss()} />
          </Suspense>
        ));
      },
      openCommunityNoteAbout: (note) => noteSheets.openAbout(note),
    };
  }, [
    t,
    viewerId,
    isAuthenticated,
    canUsePrivateApi,
    router,
    queryClient,
    noteHandlers,
    openInAllo,
    canPost,
  ]);

  useEffect(() => {
    bind(commands);
    return () => bind(null);
  }, [bind, commands]);

  return null;
}
