import { useCallback, useState } from 'react';
import { toast } from '@oxy.so/bloom/toast';
import { RiCheckDoubleLine } from '@oxy.so/bloom/icons/RiCheckDoubleLine';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { Icon, toElement } from '@oxy.so/bloom-language';
import { createLogger } from '@oxy.so/core/logger';
import type { PostUser } from '@mention/shared-types';
import CollabAcceptSheet from '@/components/Compose/CollabAcceptSheet';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import { OwnedSurfaceContent } from '@/components/common/OwnedSurfaceContent';
import type { OwnNotificationSurface } from '@/hooks/useOwnedNotificationSurfaces';
import { useStorePost } from '@/hooks/useStorePost';
import { feedService } from '@/services/feedService';
import { usePostsStore } from '@/stores/postsStore';
import type { NotificationIntent } from '@/types/notificationIntent';
import { normalizeApiError } from '@/utils/apiError';
import { presentCancelableSheet } from '@/utils/sheet';
/** A translation function, as `i18next`'s `t` is called here. */
type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

/**
 * What a notification row does beyond its press, shared by `NotificationItem` (React Native's row)
 * and the Notifications island's host, which draws the row natively and runs the same actions.
 */

const logger = createLogger('NotificationItem');

/** Marks the given notification ids read, or deletes them (single -> `[id]`, group -> all ids). */
export type NotificationIdsAction = (ids: string[], intent?: NotificationIntent) => void;

export interface NotificationMenuOptions {
  notificationIds: string[];
  hasUnread: boolean;
  t: TranslateFn;
  /** The theme's error colour, the destructive row's label. */
  errorColor: string;
  onMarkAsRead: NotificationIdsAction;
  onDelete: NotificationIdsAction;
  captureIntent: () => NotificationIntent | null;
  ownNotificationSurface: OwnNotificationSurface;
}

/**
 * A row's long press: a small action sheet offering "Mark as read" (only when the row is unread)
 * and a destructive "Delete". Dismissing the sheet is the implicit cancel; tapping a row acts,
 * then closes the sheet.
 */
export function showNotificationMenu({
  notificationIds,
  hasUnread,
  t,
  errorColor,
  onMarkAsRead,
  onDelete,
  captureIntent,
  ownNotificationSurface,
}: NotificationMenuOptions): void {
  const intent = captureIntent();
  if (!intent) return;
  void ownNotificationSurface(intent, (signal, onClosed) =>
    showCancelableActionMenu({
      signal,
      onClosed,
      label: t('common.options', { defaultValue: 'Options' }),
      groups: [
        hasUnread
          ? [
              {
                icon: toElement(Icon(RiCheckDoubleLine).size('md').foreground('muted')),
                label: t('notification.mark_read', { defaultValue: 'Mark as read' }),
                onPress: () => onMarkAsRead(notificationIds, intent),
              },
            ]
          : [],
        [
          {
            icon: toElement(Icon(RiDeleteBinLine).size('md').foreground('error')),
            label: t('notification.delete', { defaultValue: 'Delete' }),
            color: errorColor,
            onPress: () => onDelete(notificationIds, intent),
          },
        ],
      ],
    }),
  );
}

export interface CollabInviteOptions {
  /** The invited post's id (the notification's `entityId`). */
  postId: string;
  /** Whether the row is an invite at all: the post is read only then. */
  enabled: boolean;
  notificationIds: string[];
  /** The inviter as the canonical `PostUser`, or absent when the actor carried no id. */
  inviter: PostUser | undefined;
  t: TranslateFn;
  onMarkAsRead: NotificationIdsAction;
  captureIntent: () => NotificationIntent | null;
  isCurrentIntent: (intent: NotificationIntent) => boolean;
  ownNotificationSurface: OwnNotificationSurface;
}

export interface CollabInvite {
  /** The invited post, read fresh from the shared posts store (its content, its viewer state). */
  post: ReturnType<typeof useStorePost>;
  pending: boolean;
  accepted: boolean;
  declined: boolean;
  /** An answer in flight for this post. */
  busy: boolean;
  /** Accept: the sheet that confirms it (the sheet can decline too). */
  openAcceptSheet: () => void;
  decline: () => void;
}

/**
 * A collaboration invite's state and answers. The state is read from the invited post's
 * authoritative `viewerState` (derived server-side from the post's authorship): while the post
 * loads, or once the viewer has no view access (a declined private post), none of `pending`,
 * `accepted` and `declined` is true and the row shows nothing actionable. Accepting and declining
 * write the returned post to the shared posts store (every feed's and the post detail's), so the
 * state flips without a refresh.
 */
export function useCollabInvite({
  postId,
  enabled,
  notificationIds,
  inviter,
  t,
  onMarkAsRead,
  captureIntent,
  isCurrentIntent,
  ownNotificationSurface,
}: CollabInviteOptions): CollabInvite {
  const cachePosts = usePostsStore((s) => s.cachePosts);
  // Collab invites carry no backend preview: the invited post, fresh, since the invite state may
  // postdate a cached copy.
  const post = useStorePost(postId, { enabled, fresh: true });
  // An answer in flight, stamped with the post it is for so a recycled row never shows another
  // notification's request as its own.
  const [loadingFor, setLoadingFor] = useState<string | null>(null);
  const busy = loadingFor !== null && loadingFor === postId;

  const viewerState = post?.viewerState;
  const pending = viewerState?.collabInvitePending === true;
  const accepted = viewerState?.isCollaborator === true;
  // The viewer holds a collaborator entry that is neither pending nor accepted: they declined.
  const declined = viewerState?.viewerRole === 'collaborator' && !pending && !accepted;

  /** Resolves `true` once the invite is accepted. */
  const runAccept = useCallback(
    async (intent: NotificationIntent): Promise<boolean> => {
      if (!postId || !isCurrentIntent(intent)) return false;
      setLoadingFor(postId);
      try {
        const result = await feedService.acceptCollabInvite(postId, intent.viewerId);
        if (!isCurrentIntent(intent)) return false;
        if (!result.success) throw new Error('Collaboration was not accepted');
        if (result.post) cachePosts([result.post]);
        onMarkAsRead(notificationIds, intent);
        toast(
          t('collab.acceptedToast', { defaultValue: "You're now a collaborator on this post" }),
          { type: 'success' },
        );
        return true;
      } catch (error) {
        if (!isCurrentIntent(intent) || normalizeApiError(error).code === 'VIEWER_CHANGED')
          return false;
        logger.error('Failed to accept collab invite', error);
        toast(t('collab.acceptFailed', { defaultValue: 'Failed to accept invite' }), {
          type: 'error',
        });
        return false;
      } finally {
        setLoadingFor((current) => (current === postId ? null : current));
      }
    },
    [postId, cachePosts, onMarkAsRead, notificationIds, t, isCurrentIntent],
  );

  /** Resolves `true` once the invite is declined. */
  const runDecline = useCallback(
    async (intent: NotificationIntent): Promise<boolean> => {
      if (!postId || !isCurrentIntent(intent)) return false;
      setLoadingFor(postId);
      try {
        const result = await feedService.declineCollabInvite(postId, intent.viewerId);
        if (!isCurrentIntent(intent)) return false;
        if (!result.success) throw new Error('Collaboration was not declined');
        // A private post returns no post here: the actionable UI is simply dropped (the viewer
        // lost view access).
        if (result.post) cachePosts([result.post]);
        onMarkAsRead(notificationIds, intent);
        return true;
      } catch (error) {
        if (!isCurrentIntent(intent) || normalizeApiError(error).code === 'VIEWER_CHANGED')
          return false;
        logger.error('Failed to decline collab invite', error);
        toast(t('collab.declineFailed', { defaultValue: 'Failed to decline invite' }), {
          type: 'error',
        });
        return false;
      } finally {
        setLoadingFor((current) => (current === postId ? null : current));
      }
    },
    [postId, cachePosts, onMarkAsRead, notificationIds, t, isCurrentIntent],
  );

  const openAcceptSheet = useCallback(() => {
    // An invite with no identified inviter cannot be acted on.
    if (!inviter) return;
    const intent = captureIntent();
    if (!intent) return;
    void ownNotificationSurface(intent, (signal, onClosed) =>
      presentCancelableSheet(
        (surface) => (
          <OwnedSurfaceContent signal={signal}>
            <CollabAcceptSheet
              inviter={inviter}
              onAccept={async () => {
                if (signal.aborted) return;
                if (!isCurrentIntent(intent)) return surface.dismiss();
                if ((await runAccept(intent)) || !isCurrentIntent(intent)) surface.dismiss();
              }}
              onDecline={async () => {
                if (signal.aborted) return;
                if (!isCurrentIntent(intent)) return surface.dismiss();
                if ((await runDecline(intent)) || !isCurrentIntent(intent)) surface.dismiss();
              }}
              onClose={() => surface.dismiss()}
            />
          </OwnedSurfaceContent>
        ),
        { signal, onClosed },
      ),
    );
  }, [inviter, runAccept, runDecline, captureIntent, isCurrentIntent, ownNotificationSurface]);

  const decline = useCallback(() => {
    const intent = captureIntent();
    if (intent) void runDecline(intent);
  }, [captureIntent, runDecline]);

  return { post, pending, accepted, declined, busy, openAcceptSheet, decline };
}
