import type { QueryClient } from '@tanstack/react-query';
import type { HydratedStory, StoryHighlightResponse } from '@mention/shared-types/story';
import { OxyAdd } from '@oxy.so/bloom/icons/OxyAdd';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { RiPencilLine } from '@oxy.so/bloom/icons/RiPencilLine';
import { RiSubtractLine } from '@oxy.so/bloom/icons/RiSubtractLine';
import { toast } from '@oxy.so/bloom/toast';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import i18n from '@/lib/i18n';
import { confirmDialog } from '@/utils/alerts';
import { openHighlightSheet } from './openHighlightSheet';
import { saveHighlight } from './highlightService';
import { storySession } from './storySession';

/** The viewer awaits this whole chain. Keep playback and arrow shortcuts paused
 * through the menu, the picker and the editor, including dismissal animations. */
export async function ownStoryActions(
  viewer: string,
  item: HydratedStory,
  client: QueryClient,
  highlight?: StoryHighlightResponse,
  closeViewer?: () => void,
) {
  if (highlight && (!highlight.isOwn || highlight.user.id !== viewer)) return;
  const session = storySession(viewer);
  if (!session) return;
  const { signal } = session;
  const t = i18n.t.bind(i18n);
  let choice = '';
  try {
    await showCancelableActionMenu({
      signal,
      label: highlight?.highlight.title ?? t('stories.story'),
      groups: [
        highlight
          ? [
              {
                label: t('stories.highlight.edit'),
                icon: <RiPencilLine size="lg" />,
                onPress: () => {
                  choice = 'edit';
                },
              },
              {
                label: t('stories.highlight.remove'),
                icon: <RiSubtractLine size="lg" />,
                onPress: () => {
                  choice = 'remove';
                },
              },
              {
                label: t('stories.highlight.delete'),
                icon: <RiDeleteBinLine size="lg" />,
                color: 'destructive',
                onPress: () => {
                  choice = 'delete';
                },
              },
            ]
          : [
              {
                label: t('stories.highlight.addTitle'),
                icon: <OxyAdd size="lg" />,
                onPress: () => {
                  choice = 'add';
                },
              },
            ],
      ],
    });
    if (!choice || signal.aborted) return;
    if (!highlight) {
      await openHighlightSheet(viewer, { items: [item], add: true });
      return;
    }
    closeViewer?.();
    if (choice === 'edit') {
      await openHighlightSheet(viewer, { highlight: highlight.highlight, items: highlight.items });
      return;
    }
    const storyIds = highlight.items
      .filter((story) => story.id !== item.id)
      .map((story) => story.id);
    const remove = choice === 'remove' && storyIds.length > 0;
    const confirmed = await confirmDialog({
      signal,
      title: t(remove ? 'stories.highlight.removeTitle' : 'stories.highlight.deleteTitle'),
      message: t(
        remove
          ? 'stories.highlight.removeMessage'
          : choice === 'remove'
            ? 'stories.highlight.deleteLastMessage'
            : 'stories.highlight.deleteMessage',
      ),
      okText: t(remove ? 'common.remove' : 'common.delete'),
      cancelText: t('common.cancel'),
      destructive: true,
    });
    if (!confirmed || signal.aborted) return;
    const id = highlight.highlight.id;
    await saveHighlight(
      client,
      viewer,
      signal,
      remove ? { action: 'update', id, fields: { storyIds } } : { action: 'delete', id },
    );
  } catch {
    if (!signal.aborted) toast(t('stories.highlight.saveFailed'), { type: 'error' });
  } finally {
    session.onClosed();
  }
}
