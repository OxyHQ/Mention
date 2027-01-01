import { lazy, Suspense } from 'react';
import type { HydratedStory, HydratedStoryHighlight } from '@mention/shared-types/story';
import { Loading } from '@oxy.so/bloom/loading';
import i18n from '@/lib/i18n';
import { presentCancelableSheet } from '@/utils/sheet';
import { storySession } from './storySession';

const HighlightSheet = lazy(() => import('./HighlightSheet'));

export type HighlightDraft = {
  highlight?: HydratedStoryHighlight;
  items: HydratedStory[];
  add?: boolean;
};

export async function openHighlightSheet(viewer: string, draft: HighlightDraft) {
  const session = storySession(viewer);
  if (!session) return;
  const title = i18n.t(
    draft.add
      ? 'stories.highlight.addTitle'
      : draft.highlight
        ? 'stories.highlight.edit'
        : 'stories.highlight.newTitle',
  );
  await presentCancelableSheet(
    (surface) => (
      <Suspense fallback={<Loading accessibilityLabel={title} />}>
        <HighlightSheet
          viewer={viewer}
          draft={draft}
          signal={session.signal}
          onClose={() => surface.dismiss()}
        />
      </Suspense>
    ),
    {
      ...session,
      label: title,
      header: { title, largeTitle: false },
      maxWidth: 500,
      maxHeightRatio: 0.94,
      scrollable: false,
      dismissOnBack: false,
      dismissOnBackdrop: false,
    },
  );
}
