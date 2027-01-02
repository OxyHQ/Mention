import { lazy, Suspense } from 'react';
import type { HydratedPost } from '@mention/shared-types/post';
import { OxyAdd } from '@oxy.so/bloom/icons/OxyAdd';
import { OxySendPlane } from '@oxy.so/bloom/icons/OxySendPlane';
import { Loading } from '@oxy.so/bloom/loading';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import { storySession } from './storySession';
import i18n from '@/lib/i18n';
import { presentCancelableSheet } from '@/utils/sheet';
import type { StoryStickerDraft } from './StoryMedia';

const StoryComposer = lazy(() => import('./StoryComposer'));

async function presentEditor(viewer: string, post?: HydratedPost, sticker?: StoryStickerDraft) {
  if (post && post.metadata?.visibility !== 'public') return;
  const session = storySession(viewer);
  if (!session) return;
  const title = i18n.t('stories.create.title');
  await presentCancelableSheet(
    (surface) => (
      <Suspense fallback={<Loading accessibilityLabel={title} />}>
        <StoryComposer
          viewer={viewer}
          post={post}
          sticker={sticker}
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

function open(viewer: string, post?: HydratedPost) {
  void presentEditor(viewer, post);
}

/** The calling story stays paused until the editor actually leaves. Do not
 * forward the private response row, its id or the respondent's profile. */
function fromSticker(viewer: string, draft: StoryStickerDraft): Promise<void> {
  return presentEditor(
    viewer,
    undefined,
    draft.kind === 'answer'
      ? { kind: 'answer', question: draft.question, answer: draft.answer }
      : { kind: 'add_yours', overlayId: draft.overlayId, prompt: draft.prompt },
  );
}

/** The paper plane offers the story beside Allo. System Share stays a separate action. */
function offerShare(viewer: string, post: HydratedPost, sendInAllo: () => void) {
  if (post.metadata?.visibility !== 'public') return sendInAllo();
  const session = storySession(viewer);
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

export const storyCreation = { open, offerShare, fromSticker };
