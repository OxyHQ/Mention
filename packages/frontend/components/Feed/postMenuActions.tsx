import { lazy, Suspense, type ReactNode } from 'react';
import type { useRouter } from '@/lib/navigation/router';
import type { QueryClient } from '@tanstack/react-query';
import type { ActionMenuAction } from '@/components/common/actionMenuGroups';
import { createLogger } from '@oxy.so/core/logger';
import type { useTheme } from '@oxy.so/bloom/theme';
import { usePostsStore } from '@/stores/postsStore';
import { feedService } from '@/services/feedService';
import i18n from '@/lib/i18n';
import { confirmDialog } from '@/utils/alerts';
import { Platform } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { toast } from '@oxy.so/bloom/toast';
import { presentSheet } from '@/utils/sheet';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { FREE_POST_EDIT_MINUTES, PostVisibility } from '@mention/shared-types/post';
import type { HydratedPost, RecommendationFeedSource } from '@mention/shared-types';
import type { FeedItem } from '@/db';
import { RiChat3Line } from '@oxy.so/bloom/icons/RiChat3Line';
import { RiBarChartBoxLine } from '@oxy.so/bloom/icons/RiBarChartBoxLine';
import { RiBookmarkFill } from '@oxy.so/bloom/icons/RiBookmarkFill';
import { RiBookmarkLine } from '@oxy.so/bloom/icons/RiBookmarkLine';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { RiEyeOffLine } from '@oxy.so/bloom/icons/RiEyeOffLine';
import { RiFileList2Line } from '@oxy.so/bloom/icons/RiFileList2Line';
import { RiLinkM } from '@oxy.so/bloom/icons/RiLinkM';
import { RiLinksLine } from '@oxy.so/bloom/icons/RiLinksLine';
import { RiListUnordered } from '@oxy.so/bloom/icons/RiListUnordered';
import { RiMicOffLine } from '@oxy.so/bloom/icons/RiMicOffLine';
import { RiNodeTree } from '@oxy.so/bloom/icons/RiNodeTree';
import { RiPushpinLine } from '@oxy.so/bloom/icons/RiPushpinLine';
import { RiSpamLine } from '@oxy.so/bloom/icons/RiSpamLine';
import { RiThumbDownLine } from '@oxy.so/bloom/icons/RiThumbDownLine';
import { RiUnpinLine } from '@oxy.so/bloom/icons/RiUnpinLine';
import { RiCloseCircleLine } from '@oxy.so/bloom/icons/RiCloseCircleLine';
import { RiEditBoxLine } from '@oxy.so/bloom/icons/RiEditBoxLine';
import { muteService } from '@/services/muteService';
import { lanesService } from '@/services/lanesService';
import { noteLaneListsChanged } from '@/stores/laneInvalidation';
import { reportService } from '@/services/reportService';
import { lessLikeThisService } from '@/services/lessLikeThisService';
import { communityService } from '@/services/communityService';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { invalidateProfileCounts } from '@/stores/profileCountsInvalidation';
import { postPermalink } from '@/utils/postPermalink';
import {
  PostLaneSubmenu,
  PostReplySettingsSubmenu,
  PostSourcesSubmenu,
} from './PostMenuSubmenus.bloom';
import { savePostSettings } from './postSettings';
import { toElement } from '@oxy.so/bloom-language/core';

/**
 * The post overflow menu, built when the reader PRESSES "⋯" — never per row.
 *
 * This used to be `usePostActions`, a hook every mounted `PostItem` called: it
 * resolved theme, auth, i18n, router, safe-back, the bottom sheet, the query
 * client and three store selectors, then built nine action arrays of JSX icons,
 * for every row on screen, though almost no row's menu is ever opened. Now the
 * row holds one stable command (`usePostInteractions().openMenu`) and this runs
 * once per press, against the post as the store holds it at that moment — so a
 * menu can no longer act on a stale captured copy either.
 *
 * This module is reached only through `PostMenuContent`, which `PostItem`
 * loads lazily on the first ⋯ press, so its static imports (the submenus
 * included) stay out of the feed chunk. The sheets below are lazy as well: each
 * is mounted from an `onPress` through `presentSheet`, wrapped in `<Suspense>`,
 * and only the actions a reader picks should cost their service graphs.
 */
const ReportModal = lazy(() =>
  import('@/components/report/ReportModal.bloom').then((m) => ({
    default: (
      props: Parameters<typeof m.ReportModal> extends []
        ? Record<string, never>
        : NonNullable<Parameters<typeof m.ReportModal>[number]>,
    ) =>
      toElement((m.ReportModal as (...args: unknown[]) => ReturnType<typeof m.ReportModal>)(props)),
  })),
);
const AddToListSheet = lazy(() =>
  import('@/components/Lists/AddToListSheet').then((m) => ({ default: m.AddToListSheet })),
);

const logger = createLogger('postMenuActions');

/**
 * App-lifetime services the menu needs, bound once by `PostInteractionsBinder`. The menu's words
 * come from the app's i18n (`@/lib/i18n`) when it is built and when an action runs, so it needs
 * no `t`.
 */
export interface PostMenuDeps {
  theme: ReturnType<typeof useTheme>;
  viewerId: string | undefined;
  /**
   * `useAuth().canUsePrivateApi`. Save, lists, mute and report are writes on
   * the viewer's own account, so without a session they can only answer 401 —
   * a signed-out reader is not offered them at all. Reading actions (copy
   * link, the article, sources) stay. Never bare `isAuthenticated`, which is
   * true before the session can make a private call.
   */
  canUsePrivateApi: boolean;
  router: ReturnType<typeof useRouter>;
  /** The app's Back, to leave a post's own page once it is deleted. */
  back: (() => void) | undefined;
  queryClient: QueryClient;
}

export interface PostMenuParams {
  viewPost: HydratedPost;
  isOwner: boolean;
  editWindowMinutes?: number;
  /**
   * True only for the FOCUSED post on `/p/<id>` — the one surface where deleting
   * the post must also leave the screen. Passed in rather than read off the
   * route: the row knows which variant it is rendering.
   */
  isPostDetail: boolean;
  canViewInsights: boolean;
  canStopSharing: boolean;
  isSaved: boolean;
  hasArticle: boolean;
  /**
   * The viewer moderates the community hosted here the post is written in —
   * an active member of it, read off the account graph by the binder. The
   * server re-checks every action (`assertCanModerateCommunity`).
   */
  moderatesCommunity: boolean;
  /**
   * The recommendation feed this menu was opened on, when "show less like this"
   * is offered there. Absent anywhere the reader chose what they see.
   */
  recommendationFeed?: RecommendationFeedSource;
  onSave: () => Promise<void>;
  onOpenArticle: () => void;
  onInsights: () => void;
}

/** A row that opens a submenu of its own rows instead of acting. */
export interface PostMenuSubmenu {
  icon: ReactNode;
  label: string;
  /** Bloom menu rows: a flyout on web, an inline disclosure on native. */
  submenu: ReactNode;
}

export type PostMenuEntry = ActionMenuAction | PostMenuSubmenu;

export interface PostMenuActions {
  insightsAction: ActionMenuAction[];
  saveActionGroup: PostMenuEntry[];
  addToListAction: ActionMenuAction[];
  stopSharingAction: ActionMenuAction[];
  deleteAction: ActionMenuAction[];
  articleAction: ActionMenuAction[];
  sourcesAction: PostMenuEntry[];
  muteReportAction: ActionMenuAction[];
  communityModerationAction: ActionMenuAction[];
  copyLinkAction: ActionMenuAction[];
}

export function buildPostMenuActions(
  {
    viewPost,
    isOwner,
    editWindowMinutes = FREE_POST_EDIT_MINUTES,
    isPostDetail,
    canViewInsights,
    canStopSharing,
    isSaved,
    hasArticle,
    moderatesCommunity,
    recommendationFeed,
    onSave,
    onOpenArticle,
    onInsights,
  }: PostMenuParams,
  { theme, viewerId, canUsePrivateApi, router, back, queryClient }: PostMenuDeps,
): PostMenuActions {
  const { removePostEverywhere, removePostLocally, reinsertPost, updatePostEverywhere } =
    usePostsStore.getState();
  {
    const postId = viewPost?.id;
    const postUrl = postPermalink(postId);
    const isPinned = Boolean(viewPost?.metadata?.isPinned);

    const handleDelete = async () => {
      const confirmed = await confirmDialog({
        title: i18n.t('postActions.deletePost'),
        message: i18n.t('postActions.deleteConfirmMessage'),
        okText: i18n.t('postActions.delete'),
        cancelText: i18n.t('postActions.cancel'),
        destructive: true,
      });
      if (!confirmed || !postId) return;

      // Snapshot the post BEFORE removing it so a failed delete can roll the
      // optimistic removal back. Prefer the richer cached copy; fall back to
      // the post passed into the hook (the only copy available on web, where
      // SQLite — and therefore the shared cache read — is unavailable).
      const snapshot: FeedItem = usePostsStore.getState().getPostFromDb(postId) ?? viewPost;
      const authorId = viewPost?.user?.id;

      // Optimistic removal: drop it from every feed (SQLite reactive removal
      // on native; the feed query cache on web) so it vanishes instantly —
      // Twitter/Threads-style — instead of lingering through the round-trip.
      removePostEverywhere(postId);
      if (isPostDetail) back?.();

      try {
        await feedService.deletePost(postId);
        invalidateProfileCounts(queryClient, authorId);
        // The pinned slot lives in React Query (ProfileTabs); refetch it so a
        // deleted pinned post clears from the author's profile too.
        if (authorId) {
          queryClient.invalidateQueries({
            queryKey: viewerQueryKeys.pinnedPost(viewerId, authorId),
          });
        }
      } catch (e) {
        logger.error('Delete API failed — rolling back optimistic removal', e);
        // Roll back: the post still exists server-side, so re-insert it and
        // surface the error instead of leaving the UI inconsistent.
        reinsertPost(snapshot);
        toast(i18n.t('postActions.failedToDeletePost'), { type: 'error' });
      }
    };

    const insightsAction = canViewInsights
      ? [
          {
            icon: <RiBarChartBoxLine width={20} height={20} fill={theme.colors.textSecondary} />,
            label: i18n.t('postActions.insights'),
            onPress: onInsights,
          },
        ]
      : [];

    const saveActionGroup: PostMenuEntry[] = [];

    if (!canUsePrivateApi) {
      // Signed out: nothing below applies. Every row is a write on the
      // viewer's account, and `isOwner` is false without a session.
    } else if (!isSaved) {
      saveActionGroup.push({
        icon: <RiBookmarkLine width={20} height={20} fill={theme.colors.textSecondary} />,
        label: i18n.t('postActions.save'),
        onPress: onSave,
      });
    } else {
      saveActionGroup.push({
        icon: <RiBookmarkFill width={20} height={20} fill={theme.colors.textSecondary} />,
        label: i18n.t('postActions.unsave'),
        onPress: onSave,
      });
    }

    // Edit action — owner only, and the deadline depends on WHO published.
    //
    // A personal post has a time limit: the bargain there is that
    // the change lands before the post has really been read, so there is
    // nothing to disclose. A CHANNEL is a publication and its posts stay
    // editable for their whole life, because every change to the body
    // appends to a public correction trail the reader can open — the trail
    // is what buys the permanence, so the window has nothing left to
    // protect. `isOwner` is server-computed and is already true for a
    // channel post's writer, so it needs no widening here.
    if (isOwner) {
      const isChannelPost = viewPost?.user?.kind === 'channel';
      const createdAtRaw = viewPost?.metadata?.createdAt;
      const createdAtMs = createdAtRaw ? new Date(createdAtRaw).getTime() : 0;
      const withinEditWindow =
        createdAtMs > 0 && Date.now() - createdAtMs <= editWindowMinutes * 60_000;
      if (isChannelPost || withinEditWindow) {
        saveActionGroup.push({
          icon: <RiEditBoxLine width={20} height={20} fill={theme.colors.textSecondary} />,
          label: i18n.t('postActions.edit'),
          onPress: () => router.push(`/compose?editPostId=${postId}`),
        });
      }
    }

    if (isOwner) {
      saveActionGroup.push({
        icon: isPinned ? (
          <RiUnpinLine width={20} height={20} fill={theme.colors.textSecondary} />
        ) : (
          <RiPushpinLine width={20} height={20} fill={theme.colors.textSecondary} />
        ),
        label: isPinned
          ? i18n.t('postActions.unpinFromProfile')
          : i18n.t('postActions.pinToProfile'),
        onPress: async () => {
          if (!(await savePostSettings(postId, { isPinned: !isPinned }))) {
            toast(
              isPinned
                ? i18n.t('postActions.failedToUnpinPost')
                : i18n.t('postActions.failedToPinPost'),
              { type: 'error' },
            );
            return;
          }
          const authorId = viewPost?.user?.id;
          if (authorId) {
            queryClient.invalidateQueries({
              queryKey: viewerQueryKeys.pinnedPost(viewerId, authorId),
            });
          }
        },
      });
    }

    // Moving a post between the author's own lanes sits beside pinning, and
    // for the same reason: neither is an EDIT. There is no 30-minute window
    // here — the write changes no text, does not federate, emits no MTN
    // record and never sets `isEdited` (see `updatePostLane`) — so it is
    // offered for the life of the post, exactly like pin/unpin.
    //
    // A reply or a boost cannot carry a lane at all, so the action is absent
    // rather than present-and-failing.
    const isReplyOrRepost = Boolean(viewPost?.parentPostId) || Boolean(viewPost?.repost);
    if (isOwner && !isReplyOrRepost) {
      saveActionGroup.push({
        icon: <RiNodeTree width={20} height={20} fill={theme.colors.textSecondary} />,
        label: i18n.t('lanes.postActions.moveToLane'),
        submenu: toElement(PostLaneSubmenu({ post: viewPost })),
      });
    }

    if (isOwner) {
      const isHidden = Boolean(viewPost?.metadata?.hideEngagementCounts);
      saveActionGroup.push({
        icon: <RiEyeOffLine width={20} height={20} fill={theme.colors.textSecondary} />,
        label: isHidden
          ? i18n.t('postActions.showEngagementCounts')
          : i18n.t('postActions.hideEngagementCounts'),
        onPress: async () => {
          if (!(await savePostSettings(postId, { hideEngagementCounts: !isHidden }))) {
            toast(i18n.t('postActions.failedToUpdateEngagement'), { type: 'error' });
          }
        },
      });
    }

    if (isOwner) {
      saveActionGroup.push({
        icon: <RiChat3Line width={20} height={20} fill={theme.colors.textSecondary} />,
        label: i18n.t('postActions.replyOptions'),
        submenu: toElement(PostReplySettingsSubmenu({ post: viewPost })),
      });
    }

    const stopSharingAction = canStopSharing
      ? [
          {
            icon: <RiCloseCircleLine width={20} height={20} fill={theme.colors.error} />,
            label: i18n.t('collab.stopSharing', { defaultValue: 'Stop sharing' }),
            onPress: async () => {
              const confirmed = await confirmDialog({
                title: i18n.t('collab.stopSharingTitle', {
                  defaultValue: 'Stop sharing this post?',
                }),
                message: i18n.t('collab.stopSharingMessage', {
                  defaultValue:
                    'This post will be removed from your profile. Other collaborators can still see it.',
                }),
                okText: i18n.t('collab.stopSharing', { defaultValue: 'Stop sharing' }),
                cancelText: i18n.t('postActions.cancel'),
                destructive: true,
              });
              if (!confirmed || !postId) return;
              try {
                const result = await feedService.stopCollabSharing(postId);
                if (result.post) {
                  updatePostEverywhere(postId, () => result.post as HydratedPost);
                } else {
                  removePostEverywhere(postId);
                }
                toast(
                  i18n.t('collab.stopSharingSuccess', {
                    defaultValue: 'You stopped sharing this post',
                  }),
                  { type: 'success' },
                );
              } catch (e) {
                logger.error('Stop sharing failed', e);
                toast(
                  i18n.t('collab.stopSharingFailed', { defaultValue: 'Failed to stop sharing' }),
                  {
                    type: 'error',
                  },
                );
              }
            },
            color: theme.colors.error,
          },
        ]
      : [];

    const deleteAction = isOwner
      ? [
          {
            icon: <RiDeleteBinLine width={20} height={20} fill={theme.colors.error} />,
            label: i18n.t('postActions.delete'),
            onPress: handleDelete,
            color: theme.colors.error,
          },
        ]
      : [];

    const articleAction = hasArticle
      ? [
          {
            icon: <RiFileList2Line width={20} height={20} fill={theme.colors.textSecondary} />,
            label: i18n.t('post.viewArticle', { defaultValue: 'View article' }),
            onPress: () => {
              onOpenArticle();
            },
          },
        ]
      : [];

    const sources = viewPost?.attachments?.sources ?? [];
    const sourcesAction: PostMenuEntry[] =
      sources.length > 0
        ? [
            {
              icon: <RiLinksLine width={20} height={20} fill={theme.colors.textSecondary} />,
              label: i18n.t('post.sources'),
              submenu: toElement(PostSourcesSubmenu({ sources })),
            },
          ]
        : [];

    const handleMuteUser = async () => {
      const userId = viewPost?.user?.id;
      const username =
        getNormalizedUserHandle(viewPost?.user) || viewPost?.user?.name?.displayName || 'this user';

      if (!userId) {
        toast(i18n.t('postActions.unableToMuteUser'), { type: 'error' });
        return;
      }

      const confirmed = await confirmDialog({
        title: i18n.t('postActions.muteUser', { username }),
        message: i18n.t('postActions.muteConfirmMessage', { username }),
        okText: i18n.t('postActions.mute'),
        cancelText: i18n.t('postActions.cancel'),
        destructive: false,
      });

      if (!confirmed) return;

      const success = await muteService.muteUser(userId, viewerId);
      if (success) {
        toast(i18n.t('postActions.userMuted', { username }), { type: 'success' });
      } else {
        toast(i18n.t('postActions.failedToMuteUser'), { type: 'error' });
      }
    };

    const handleReportPost = () => {
      void presentSheet(
        (surface) => (
          <Suspense fallback={null}>
            <ReportModal
              visible={true}
              onClose={() => surface.dismiss()}
              onSubmit={async (categories, details) => {
                const success = await reportService.reportPost(postId, categories, details);
                if (success) {
                  toast(i18n.t('postActions.thankYouReport'), { type: 'success' });
                } else {
                  toast(i18n.t('postActions.failedToSubmitReport'), { type: 'error' });
                }
              }}
            />
          </Suspense>
        ),
        { label: i18n.t('postActions.reportPost') },
      );
    };

    const postLane = viewPost?.lane;

    /**
     * Silence ONE track of one publisher, without unfollowing them — the
     * reader's half of the feature.
     *
     * Narrower than muting the author on purpose, so it is offered first: a
     * reader who does not want the dev notes still wants the person.
     */
    const handleMuteLane = async (username: string) => {
      if (!postLane) return;

      const confirmed = await confirmDialog({
        title: i18n.t('lanes.postActions.muteLane', {
          lane: postLane.name,
          username,
          defaultValue: 'Mute «{{lane}}» from @{{username}}',
        }),
        message: i18n.t('lanes.postActions.muteLaneConfirm', {
          lane: postLane.name,
          username,
          defaultValue:
            'Posts on «{{lane}}» stop appearing in your feeds. You keep following @{{username}}, and everything else they post still reaches you.',
        }),
        okText: i18n.t('postActions.mute'),
        cancelText: i18n.t('postActions.cancel'),
        destructive: false,
      });
      if (!confirmed) return;

      try {
        await lanesService.mute(postLane.id);
        // A mute is a filter over EVERY feed this reader opens, so the
        // held feed reads all have to be revalidated.
        noteLaneListsChanged('mute');
        toast(
          i18n.t('lanes.postActions.laneMuted', {
            lane: postLane.name,
            defaultValue: '«{{lane}}» muted',
          }),
          { type: 'success' },
        );
      } catch (e) {
        logger.error('Failed to mute lane', e);
        toast(
          i18n.t('lanes.postActions.muteLaneFailed', { defaultValue: 'Failed to mute this lane' }),
          {
            type: 'error',
          },
        );
      }
    };

    // Kept by the server first, so a post only leaves the feed once it will stay
    // out. It leaves that one feed: a profile or Following still shows it.
    // The list in Settings is read again after a tap and after its undo.
    const listChanged = () =>
      void queryClient.invalidateQueries({
        queryKey: viewerQueryKeys.lessLikeThisList(viewerId),
      });
    const handleLessLikeThis = async (feed: RecommendationFeedSource) => {
      if (!(await lessLikeThisService.say(postId, viewerId))) {
        toast(i18n.t('postActions.lessLikeThisFailed'), { type: 'error' });
        return;
      }
      removePostLocally(postId, feed);
      listChanged();
      toast(i18n.t('postActions.lessLikeThisDone'), {
        type: 'success',
        action: {
          label: i18n.t('postActions.lessLikeThisUndo'),
          onClick: () => {
            void lessLikeThisService.takeBack(postId, viewerId).then((undone) => {
              if (undone) listChanged();
              toast(
                i18n.t(
                  undone ? 'postActions.lessLikeThisUndone' : 'postActions.lessLikeThisUndoFailed',
                ),
                { type: undone ? 'success' : 'error' },
              );
            });
          },
        },
      });
    };

    const muteReportAction: ActionMenuAction[] = [];

    if (
      recommendationFeed &&
      !isOwner &&
      canUsePrivateApi &&
      viewPost?.metadata?.visibility === PostVisibility.PUBLIC
    ) {
      muteReportAction.push({
        icon: <RiThumbDownLine width={20} height={20} fill={theme.colors.textSecondary} />,
        label: i18n.t('postActions.lessLikeThis'),
        onPress: () => handleLessLikeThis(recommendationFeed),
      });
    }

    if (!isOwner && canUsePrivateApi) {
      const username =
        getNormalizedUserHandle(viewPost?.user) || viewPost?.user?.name?.displayName || 'user';
      if (postLane) {
        muteReportAction.push({
          icon: <RiMicOffLine width={20} height={20} fill={theme.colors.textSecondary} />,
          label: i18n.t('lanes.postActions.muteLane', {
            lane: postLane.name,
            username,
            defaultValue: 'Mute «{{lane}}» from @{{username}}',
          }),
          onPress: () => handleMuteLane(username),
        });
      }
      muteReportAction.push({
        icon: <RiMicOffLine width={20} height={20} fill={theme.colors.textSecondary} />,
        label: i18n.t('postActions.muteUser', { username }),
        onPress: handleMuteUser,
      });

      muteReportAction.push({
        icon: <RiSpamLine width={20} height={20} fill={theme.colors.error} />,
        label: i18n.t('postActions.reportPost'),
        onPress: handleReportPost,
        color: theme.colors.error,
      });
    }

    const addToListAction: ActionMenuAction[] = [];
    const authorId = viewPost?.user?.id;
    if (!isOwner && authorId && canUsePrivateApi) {
      const authorHandle = getNormalizedUserHandle(viewPost?.user) || '';
      addToListAction.push({
        icon: <RiListUnordered width={20} height={20} fill={theme.colors.textSecondary} />,
        label: i18n.t('lists.addTo.menuItem', { defaultValue: 'Add/remove from lists' }),
        onPress: () => {
          void presentSheet((surface) => (
            <Suspense fallback={null}>
              <AddToListSheet
                targetUserId={authorId}
                targetLabel={authorHandle ? `@${authorHandle}` : undefined}
                onClose={() => surface.dismiss()}
              />
            </Suspense>
          ));
        },
      });
    }

    // A community moderator's two actions on a post written in it. Removing it
    // takes it out of the community — it stays its author's — and banning its
    // author refuses their posts there from now on. Neither is offered on the
    // moderator's own post's author (a moderator cannot ban themselves).
    const communityModerationAction: ActionMenuAction[] = [];
    const community = viewPost?.community;
    if (moderatesCommunity && community?.id && postId) {
      const communityHandle = getNormalizedUserHandle(community) || '';
      const authorHandle = getNormalizedUserHandle(viewPost?.user) || '';
      communityModerationAction.push({
        icon: <RiEyeOffLine width={20} height={20} fill={theme.colors.textSecondary} />,
        label: i18n.t('communities.postActions.remove', {
          community: communityHandle,
          defaultValue: 'Remove from !{{community}}',
        }),
        onPress: async () => {
          const confirmed = await confirmDialog({
            title: i18n.t('communities.postActions.removeTitle', {
              defaultValue: 'Remove this post from the community?',
            }),
            message: i18n.t('communities.postActions.removeMessage', {
              defaultValue:
                'It stays on its author’s profile, but leaves the community and its members’ feeds, here and on the fediverse.',
            }),
            okText: i18n.t('communities.postActions.removeConfirm', { defaultValue: 'Remove' }),
            cancelText: i18n.t('postActions.cancel'),
            destructive: true,
          });
          if (!confirmed) return;
          try {
            await communityService.removePost(community.id, postId);
            updatePostEverywhere(postId, (prev) => ({ ...prev, community: undefined }));
            toast(
              i18n.t('communities.postActions.removed', {
                defaultValue: 'Removed from the community',
              }),
              {
                type: 'success',
              },
            );
          } catch (e) {
            logger.error('Failed to remove a post from its community', e);
            toast(
              i18n.t('communities.postActions.removeFailed', {
                defaultValue: 'Could not remove the post',
              }),
              { type: 'error' },
            );
          }
        },
      });
      const authorId = viewPost?.user?.id;
      if (authorId && authorId !== viewerId) {
        communityModerationAction.push({
          icon: <RiSpamLine width={20} height={20} fill={theme.colors.error} />,
          label: i18n.t('communities.postActions.ban', {
            username: authorHandle,
            community: communityHandle,
            defaultValue: 'Ban @{{username}} from !{{community}}',
          }),
          color: theme.colors.error,
          onPress: async () => {
            const confirmed = await confirmDialog({
              title: i18n.t('communities.postActions.banTitle', {
                username: authorHandle,
                defaultValue: 'Ban @{{username}}?',
              }),
              message: i18n.t('communities.postActions.banMessage', {
                defaultValue:
                  'They can no longer post or reply in this community. What they already posted stays until you remove it.',
              }),
              okText: i18n.t('communities.postActions.banConfirm', { defaultValue: 'Ban' }),
              cancelText: i18n.t('postActions.cancel'),
              destructive: true,
            });
            if (!confirmed) return;
            try {
              await communityService.ban(community.id, authorId);
              void queryClient.invalidateQueries({
                queryKey: viewerQueryKeys.communityBans(viewerId, community.id),
              });
              toast(
                i18n.t('communities.postActions.banned', {
                  defaultValue: 'Banned from the community',
                }),
                {
                  type: 'success',
                },
              );
            } catch (e) {
              logger.error('Failed to ban a member from a community', e);
              toast(
                i18n.t('communities.postActions.banFailed', { defaultValue: 'Could not ban them' }),
                {
                  type: 'error',
                },
              );
            }
          },
        });
      }
    }

    const copyLinkAction = [
      {
        icon: <RiLinkM width={20} height={20} fill={theme.colors.textSecondary} />,
        label: i18n.t('postActions.copyLink'),
        onPress: async () => {
          try {
            if (Platform.OS === 'web') {
              await navigator.clipboard.writeText(postUrl);
            } else {
              await Clipboard.setStringAsync(postUrl);
            }
          } catch {
            logger.warn('Failed to copy link');
          }
        },
      },
    ];

    return {
      insightsAction,
      saveActionGroup,
      addToListAction,
      stopSharingAction,
      deleteAction,
      articleAction,
      sourcesAction,
      muteReportAction,
      communityModerationAction,
      copyLinkAction,
    };
  }
}
