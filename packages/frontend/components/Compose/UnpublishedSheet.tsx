import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from '@/lib/navigation/router';
import { View, Text, TouchableOpacity } from 'react-native';
import { useTheme } from '@oxy.so/bloom/theme';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { toast } from '@oxy.so/bloom/toast';
import { createLogger } from '@oxy.so/core/logger';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';
import { PageHeader } from '@oxy.so/bloom/page-header';
import type { HydratedPost } from '@mention/shared-types';
import type { Draft } from '@/hooks/useDrafts';
import { useScheduledPosts } from '@/hooks/useScheduledPosts';
import { useServerDrafts } from '@/hooks/useServerDrafts';
import { DraftsList } from './DraftsList.bloom';
import { ScheduledPostsList } from './ScheduledPostsList.bloom';
import { ScheduledPostPreview } from './ScheduledPostPreview.bloom';
import { ServerDraftPreview } from './ServerDraftPreview.bloom';
import { DraftPreview } from './DraftPreview.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

const logger = createLogger('UnpublishedSheet');

export type UnpublishedTab = 'drafts' | 'scheduled';

interface UnpublishedSheetProps {
  onClose: () => void;
  onLoadDraft: (draft: Draft) => void | Promise<void>;
  currentDraftId: string | null;
}

interface TabButtonProps {
  label: string;
  count?: number;
  isActive: boolean;
  onPress: () => void;
}

const TabButton: React.FC<TabButtonProps> = ({ label, count, isActive, onPress }) => {
  const theme = useTheme();

  return (
    <TouchableOpacity
      className="flex-1 flex-row items-center justify-center gap-1.5 py-3 border-b-2"
      style={{ borderBottomColor: isActive ? theme.colors.primary : 'transparent' }}
      onPress={onPress}
      activeOpacity={0.75}
      accessibilityRole="tab"
      accessibilityState={{ selected: isActive }}
    >
      <Text
        className="text-[15px] font-semibold"
        style={{ color: isActive ? theme.colors.primary : theme.colors.textSecondary }}
      >
        {label}
      </Text>
      {count !== undefined && count > 0 && (
        <View
          className="min-w-5 px-1.5 py-0.5 rounded-full items-center"
          style={{ backgroundColor: isActive ? theme.colors.primary : theme.colors.border }}
        >
          <Text
            className="text-[11px] font-semibold"
            style={{ color: isActive ? theme.colors.card : theme.colors.textSecondary }}
          >
            {count}
          </Text>
        </View>
      )}
    </TouchableOpacity>
  );
};

/**
 * Everything the viewer has written but not published, in one sheet.
 *
 * Drafts and scheduled posts are the same shelf from the user's point of view —
 * "things I wrote that aren't out yet" — so they are two TABS rather than two
 * sheets behind two header icons. That is also the shortest fix for how this
 * surface was found missing: people went looking for their scheduled posts in
 * the drafts sheet, which is precisely where the tab now sits.
 *
 * The scheduled query lives here, not in the list, so the tab can show its count
 * (and warm the cache) while the drafts tab is the one on screen.
 *
 * Previewing a scheduled post REPLACES the sheet's body rather than opening a
 * second sheet on top of this one: the preview is a deeper level of the same
 * shelf, and stacking sheets buys nothing but a second dismiss gesture.
 *
 * The drafts tab lists drafts from BOTH places they live — the viewer's account
 * and this device — as one list (`DraftsList`, over `useDraftsList`). An account
 * draft's preview replaces the body like a scheduled post's does, and is looked
 * up by id in the same cached query the list reads, so the two cannot disagree.
 */
const UnpublishedSheet: React.FC<UnpublishedSheetProps> = ({
  onClose,
  onLoadDraft,
  currentDraftId,
}) => {
  const { t } = useTranslation();
  const [switchingDraft, setSwitchingDraft] = useState(false);
  const switchingRef = useRef(false);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const openDraft = useCallback(
    async (draft: Draft) => {
      if (switchingRef.current) return;
      switchingRef.current = true;
      setSwitchingDraft(true);
      try {
        await onLoadDraft(draft);
      } catch (error) {
        logger.error('Failed to open draft', error);
        if (mountedRef.current)
          toast(
            t('compose.deviceDrafts.loadError', {
              defaultValue: "We couldn't load the drafts saved on this device",
            }),
            { type: 'error' },
          );
      } finally {
        switchingRef.current = false;
        if (mountedRef.current) setSwitchingDraft(false);
      }
    },
    [onLoadDraft, t],
  );
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<UnpublishedTab>('drafts');
  const [previewPostId, setPreviewPostId] = useState<string | null>(null);
  // A draft is LOCAL, so unlike a scheduled post there is no server list to look
  // it back up in — the draft object itself is the only handle there is.
  const [previewDraft, setPreviewDraft] = useState<Draft | null>(null);
  const [previewServerDraftId, setPreviewServerDraftId] = useState<string | null>(null);
  const {
    scheduledPosts,
    isLoading,
    isError,
    refetch,
    cancelScheduledPost,
    publishScheduledPostNow,
    viewerId,
  } = useScheduledPosts();
  const { serverDrafts, publishServerDraft, deleteServerDraft } = useServerDrafts();

  const showDrafts = useCallback(() => setActiveTab('drafts'), []);
  const showScheduled = useCallback(() => setActiveTab('scheduled'), []);

  const openPreview = useCallback((post: HydratedPost) => setPreviewPostId(post.id), []);
  const closePreview = useCallback(() => setPreviewPostId(null), []);
  const openDraftPreview = useCallback((draft: Draft) => setPreviewDraft(draft), []);
  const closeDraftPreview = useCallback(() => setPreviewDraft(null), []);
  const openServerDraftPreview = useCallback(
    (post: HydratedPost) => setPreviewServerDraftId(post.id),
    [],
  );
  const closeServerDraftPreview = useCallback(() => setPreviewServerDraftId(null), []);

  /**
   * Editing reuses the composer's OWN edit route rather than the drafts loader.
   * `onLoadDraft` restores a LOCAL draft — a different shape, with no post id —
   * so saving it would create a second post and leave the scheduled one behind.
   * `/compose?editPostId=` already loads a server post through
   * `GET /posts/:id/edit-source` and saves through `PUT /posts/:id`, which is
   * exactly the update this needs.
   *
   * A server draft takes the same route, for the same reason: it is a server
   * post, so it is edited in place and stays a draft. It is published from here,
   * not from the composer, whose Save on an existing post is an edit.
   */
  const editPost = useCallback(
    (post: HydratedPost) => {
      onClose();
      router.push(`/compose?editPostId=${encodeURIComponent(post.id)}`);
    },
    [onClose, router],
  );

  // Held by ID, not by value: a refetch (or the cancel that drops a row) must be
  // able to take the preview down or refresh it, which a captured object could
  // not do — it would keep rendering a post the server no longer has.
  const previewPost =
    previewPostId === null ? undefined : scheduledPosts.find((post) => post.id === previewPostId);

  // By id, like the scheduled preview, so publishing or deleting it from the row
  // (or a refetch that no longer has it) takes the preview down.
  const previewServerDraft =
    previewServerDraftId === null
      ? undefined
      : serverDrafts.find((post) => post.id === previewServerDraftId);

  if (previewServerDraft) {
    return (
      <View className="flex-1 max-h-[600px] bg-background">
        {toElement(
          ServerDraftPreview({
            post: previewServerDraft,
            onBack: closeServerDraftPreview,
            onEdit: () => editPost(previewServerDraft),
            onPublish: publishServerDraft,
            onDelete: deleteServerDraft,
            onDone: closeServerDraftPreview,
          }),
        )}
      </View>
    );
  }

  if (previewDraft) {
    return (
      <View className="flex-1 max-h-[600px] bg-background">
        {toElement(
          DraftPreview({
            draft: previewDraft,
            onBack: closeDraftPreview,
            onEdit: () => {
              closeDraftPreview();
              void openDraft(previewDraft);
            },
          }),
        )}
      </View>
    );
  }

  if (previewPost) {
    return (
      <View className="flex-1 max-h-[600px] bg-background">
        {toElement(
          ScheduledPostPreview({
            post: previewPost,
            onBack: closePreview,
            onEdit: () => editPost(previewPost),
            onPublishNow: publishScheduledPostNow,
            onCancel: cancelScheduledPost,
            onCancelled: closePreview,
          }),
        )}
      </View>
    );
  }

  return (
    <View className="flex-1 max-h-[600px] bg-background">
      <PageHeader
        title={t('compose.unpublished', { defaultValue: 'Unpublished' })}
        safeArea={false}
        actions={
          <Button
            appearance="subtle"
            tone="neutral"
            iconOnly
            leadingIcon={RiCloseLine}
            onPress={onClose}
            accessibilityLabel={t('common.close', { defaultValue: 'Close' })}
          />
        }
      />

      {switchingDraft && <Text accessibilityRole="alert">{t('common.saving')}</Text>}
      <View
        pointerEvents={switchingDraft ? 'none' : 'auto'}
        accessibilityElementsHidden={switchingDraft}
        importantForAccessibility={switchingDraft ? 'no-hide-descendants' : 'auto'}
        style={{ flex: 1 }}
      >
        <View className="flex-row border-b border-border" accessibilityRole="tablist">
          <TabButton
            label={t('compose.drafts')}
            isActive={activeTab === 'drafts'}
            onPress={showDrafts}
          />
          <TabButton
            label={t('compose.scheduled.tab', { defaultValue: 'Scheduled' })}
            count={scheduledPosts.length}
            isActive={activeTab === 'scheduled'}
            onPress={showScheduled}
          />
        </View>

        {activeTab === 'drafts'
          ? toElement(
              DraftsList({
                onLoadDraft: openDraft,
                onPreviewDraft: openDraftPreview,
                currentDraftId,
                onPreviewServerDraft: openServerDraftPreview,
                onEditServerDraft: editPost,
              }),
            )
          : toElement(
              ScheduledPostsList({
                posts: scheduledPosts,
                isLoading,
                isError,
                onRetry: refetch,
                onPreview: openPreview,
                onEdit: editPost,
                onCancel: cancelScheduledPost,
                viewerId,
              }),
            )}
      </View>
    </View>
  );
};

export default UnpublishedSheet;
