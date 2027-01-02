import { withChoices } from '@/components/forms/formChunks';
import { lazy, Suspense, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Loading } from '@oxy.so/bloom/loading';
import { useAuth } from '@oxy.so/services/ui/client';
import type { HydratedPost } from '@mention/shared-types';
import type { PostInteractions } from '@/components/Feed/postInteractions';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { presentCancelableSheet } from '@/utils/sheet';
import { usePlaylistsContaining, watchSaveSession } from './playlists';

const SavePlaylistSheet = lazy(() => withChoices(import('./SavePlaylistSheet')));

export function useWatchSave(
  post: HydratedPost,
  interactions: Pick<PostInteractions, 'requireSession' | 'toggleSave'>,
) {
  const { t } = useTranslation();
  const { user, isAuthResolved, canUsePrivateApi } = useAuth();
  const active = useSyncExternalStore(subscribeAccount, currentAccountId, () => null);
  const viewer = isAuthResolved && canUsePrivateApi && user?.id === active ? user.id : undefined;
  const membership = usePlaylistsContaining(viewer, post.id);

  function open() {
    if (!interactions.requireSession() || !viewer) return;
    const session = watchSaveSession(viewer);
    if (!session) return;
    const title = t('watch.save.title');
    void presentCancelableSheet(
      () => (
        <Suspense fallback={<Loading accessibilityLabel={title} />}>
          <SavePlaylistSheet
            viewer={viewer}
            post={post}
            signal={session.signal}
            onBookmark={() => interactions.toggleSave(post, 'videos')}
          />
        </Suspense>
      ),
      {
        ...session,
        label: title,
        header: { title, largeTitle: false },
        maxWidth: 460,
      },
    );
  }

  return { saved: !!viewer && !!membership.data?.length, open };
}
