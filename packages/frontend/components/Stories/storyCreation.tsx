import { lazy, Suspense } from 'react';
import type { HydratedPost } from '@mention/shared-types/post';
import { OxyAdd } from '@oxy.so/bloom/icons/OxyAdd';
import { OxySendPlane } from '@oxy.so/bloom/icons/OxySendPlane';
import { Loading } from '@oxy.so/bloom/loading';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import i18n from '@/lib/i18n';
import { presentCancelableSheet } from '@/utils/sheet';

const StoryComposer = lazy(() => import('./StoryComposer'));

/** A sheet outlives the row that opened it, but never its account. */
function owner(viewer: string) {
  if (currentAccountId() !== viewer) return null;
  const controller = new AbortController();
  const unsubscribe = subscribeAccount(() => {
    if (currentAccountId() !== viewer) {
      controller.abort();
      unsubscribe();
    }
  });
  // A menu closes before dispatching the tapped action, even when reduced
  // motion makes the close immediate. Only a session change cancels it.
  return { signal: controller.signal, onClosed: unsubscribe };
}

function open(viewer: string, post?: HydratedPost) {
  if (post && post.metadata?.visibility !== 'public') return;
  const session = owner(viewer);
  if (!session) return;
  const title = i18n.t('stories.create.title');
  void presentCancelableSheet(
    (surface) => (
      <Suspense fallback={<Loading accessibilityLabel={title} />}>
        <StoryComposer
          viewer={viewer}
          post={post}
          signal={session.signal}
          onClose={() => surface.dismiss()}
        />
      </Suspense>
    ),
    {
      ...session,
      label: title,
      header: { title, largeTitle: false },
      maxHeightRatio: 0.98,
      maxWidth: 500,
      dismissOnBackdrop: false,
      // The editor owns Back through Bloom's header, including Android Back.
      dismissOnBack: false,
    },
  );
}

/** The paper plane offers the story beside Allo. System Share stays a separate action. */
function offerShare(viewer: string, post: HydratedPost, sendInAllo: () => void) {
  if (post.metadata?.visibility !== 'public') return sendInAllo();
  const session = owner(viewer);
  if (!session) return;
  void showCancelableActionMenu({
    ...session,
    label: i18n.t('videos.share'),
    groups: [
      [
        {
          label: i18n.t('videos.sendInAllo'),
          icon: <OxySendPlane size="lg" />,
          onPress: sendInAllo,
        },
        {
          label: i18n.t('stories.addToStory'),
          icon: <OxyAdd size="lg" />,
          onPress: () => open(viewer, post),
        },
      ],
    ],
  });
}

export const storyCreation = { open, offerShare };
