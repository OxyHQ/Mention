import { lazy, Suspense } from 'react';
import { OxyAdd } from '@oxy.so/bloom/icons/OxyAdd';
import { OxyReport } from '@oxy.so/bloom/icons/OxyReport';
import { OxyVolumeMute } from '@oxy.so/bloom/icons/OxyVolumeMute';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { Loading } from '@oxy.so/bloom/loading';
import { toast } from '@oxy.so/bloom/toast';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import { OwnedSurfaceContent } from '@/components/common/OwnedSurfaceContent';
import i18n from '@/lib/i18n';
import type { Href } from '@/lib/navigation/router';
import { confirmDialog } from '@/utils/alerts';
import { presentCancelableSheet } from '@/utils/sheet';
import { openHighlightSheet } from './openHighlightSheet';
import {
  type StoryAction,
  deleteStory,
  muteStoryAuthor,
  reportStory,
  validAction,
} from './storyActionService';

const StoryViewers = lazy(() => import('./StoryViewers'));
const ReportModal = lazy(() => import('@/components/report/ReportModal'));

export async function showStoryViewers(action: StoryAction) {
  const { item, viewer, owner, signal } = action;
  if (owner !== viewer || !validAction(action)) return;
  const title = i18n.t('stories.seenBy', { count: item.viewerCount });
  let destination: Href | undefined;
  await presentCancelableSheet(
    (surface) => (
      <OwnedSurfaceContent signal={signal}>
        <Suspense fallback={<Loading accessibilityLabel={title} />}>
          <StoryViewers
            action={action}
            onProfile={(href) => {
              destination = href;
              surface.dismiss();
            }}
          />
        </Suspense>
      </OwnedSurfaceContent>
    ),
    {
      signal,
      label: title,
      header: { title, largeTitle: false },
      maxWidth: 500,
      scrollable: false,
    },
  );
  if (validAction(action)) return destination;
}

async function showStoryReport(action: StoryAction) {
  const { signal } = action;
  const title = i18n.t('stories.menu.report');
  let report: { categories: string[]; details?: string } | undefined;
  await presentCancelableSheet(
    (surface) => (
      <OwnedSurfaceContent signal={signal}>
        <Suspense fallback={<Loading accessibilityLabel={title} />}>
          <ReportModal
            visible
            title={title}
            onClose={() => surface.dismiss()}
            onSubmit={(categories, details) => {
              report = { categories, details };
            }}
          />
        </Suspense>
      </OwnedSurfaceContent>
    ),
    { signal, label: title, scrollable: false },
  );
  if (!report || !validAction(action)) return;
  const t = i18n.t.bind(i18n);
  try {
    await reportStory(action, report.categories, report.details);
    if (validAction(action)) toast(t('report.thankYou'), { type: 'success' });
  } catch {
    if (validAction(action)) toast(t('report.failed'), { type: 'error' });
  }
}

export async function showStoryMenu(action: StoryAction, close: () => void) {
  const { viewer, owner, item, signal } = action;
  if (!validAction(action)) return;
  const t = i18n.t.bind(i18n);
  let choice = '';
  await showCancelableActionMenu({
    signal,
    label: t('stories.story'),
    groups: [
      owner === viewer
        ? [
            {
              label: t('stories.highlight.addTitle'),
              icon: <OxyAdd size="lg" />,
              onPress: () => {
                choice = 'highlight';
              },
            },
            {
              label: t('stories.menu.delete'),
              icon: <RiDeleteBinLine size="lg" />,
              color: 'destructive',
              onPress: () => {
                choice = 'delete';
              },
            },
          ]
        : [
            {
              label: t('stories.menu.mute'),
              icon: <OxyVolumeMute size="lg" />,
              onPress: () => {
                choice = 'mute';
              },
            },
            {
              label: t('stories.menu.report'),
              icon: <OxyReport size="lg" />,
              color: 'destructive',
              onPress: () => {
                choice = 'report';
              },
            },
          ],
    ],
  });
  if (!validAction(action)) return;
  if (choice === 'highlight') await openHighlightSheet(viewer, { items: [item], add: true });
  if (choice === 'report') await showStoryReport(action);
  if (choice === 'delete') {
    const confirmed = await confirmDialog({
      signal,
      title: t('stories.delete.title'),
      message: t('stories.delete.message'),
      okText: t('common.delete'),
      cancelText: t('common.cancel'),
      destructive: true,
    });
    if (!confirmed || !validAction(action)) return;
    await deleteStory(action);
    if (validAction(action)) close();
  }
  if (choice === 'mute') {
    await muteStoryAuthor(action);
    if (validAction(action)) {
      toast(t('stories.muted'), { type: 'success' });
      close();
    }
  }
}
