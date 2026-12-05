import { useScreenBack } from '@oxy.so/bloom/screen';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import {
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@oxy.so/bloom/dropdown-menu';
import { RiInformationLine } from '@oxy.so/bloom/icons/RiInformationLine';
import { RiTeamLine } from '@oxy.so/bloom/icons/RiTeamLine';
import { useTheme } from '@oxy.so/bloom/theme';
import { isMentionCommunity } from '@mention/shared-types/profileUrls';
import { isRecommendationFeedSource } from '@mention/shared-types/mtn/feedDescriptor';
import type { HydratedPost } from '@mention/shared-types';
import { openPostBoostInfo } from '@/components/Post/Boost/PostBoostInfo';
import { createCommunityNoteSheets } from '@/components/CommunityNotes/useCommunityNoteSheets';
import { useOperatesAccount } from '@/components/Profile/hooks/useOperatesAccount';
import { useCommunityNoteHandlerContext } from '@/context/CommunityNoteHandlersContext';
import { useCommunitiesPreview } from '@/hooks/useCommunitiesPreview.bloom';
import { useLessLikeThisAvailable } from '@/hooks/useLessLikeThisAvailable';
import { useRouter } from '@/lib/navigation/router';
import { buildPostMenuActions, type PostMenuEntry } from './postMenuActions';
import { useMentionPlusFeatures } from '@/hooks/useMentionPlusFeatures';
import { currentPost, usePostInteractions } from './postInteractions';

interface PostMenuContentProps {
  post: HydratedPost;
  /** The focused post on `/p/<id>`: deleting it also leaves the screen. */
  isPostDetail: boolean;
  /** Feed descriptor, attributed to a save made from the menu. */
  source?: string;
  /** The article reader is row-local state (a modal the row renders). */
  onOpenArticle: () => void;
  /** Captured by the row so portals retain the originating host. */
  onInsights: () => void;
}

/**
 * The rows of a post's ⋯ menu. Mounted only while the menu is OPEN (the header
 * renders it inside Bloom's `DropdownMenu`), so the services it reads — theme,
 * viewer, router, sheets, the account graph — are resolved once per open, not
 * once per row of a feed (issue #1103). The post is read as the store holds it
 * NOW, falling back to the copy the row rendered.
 */
export function PostMenuContent({
  post: rowPost,
  isPostDetail,
  source,
  onOpenArticle,
  onInsights,
}: PostMenuContentProps) {
  const theme = useTheme();
  const { t } = useTranslation();
  const { user, canUsePrivateApi } = useAuth();
  const router = useRouter();
  const back = useScreenBack();
  const queryClient = useQueryClient();
  const noteHandlers = useCommunityNoteHandlerContext();
  const interactions = usePostInteractions();
  const communitiesPreview = useCommunitiesPreview();

  const post = currentPost(rowPost);
  const { viewerState, community } = post;
  const permissions = post.permissions ?? {};
  const isOwner = viewerState?.isOwner ?? false;
  const plus = useMentionPlusFeatures(isOwner && canUsePrivateApi);

  // A moderator of the community hosted here the post is written in gets its
  // moderation actions. Who moderates is the account graph's answer (an active
  // member, the rule the server enforces).
  const hostsCommunity = communitiesPreview && canUsePrivateApi && isMentionCommunity(community);
  const moderatesCommunity = useOperatesAccount({
    accountId: hostsCommunity ? community?.id : undefined,
    accountKind: community?.kind,
  });

  const recommendationFeed = source && isRecommendationFeedSource(source) ? source : undefined;
  const offersLessLikeThis = useLessLikeThisAvailable(Boolean(recommendationFeed) && !isOwner);

  const actions = buildPostMenuActions(
    {
      viewPost: post,
      isOwner,
      editWindowMinutes: plus?.editWindowMinutes,
      isPostDetail,
      canViewInsights: permissions.canViewInsights ?? isOwner,
      canStopSharing: permissions.canStopSharing ?? false,
      isSaved: viewerState?.isSaved ?? false,
      hasArticle: Boolean(post.attachments?.article),
      moderatesCommunity,
      recommendationFeed: offersLessLikeThis ? recommendationFeed : undefined,
      onSave: () => interactions.toggleSave(post, source),
      onOpenArticle,
      onInsights,
    },
    {
      theme,
      viewerId: user?.id,
      canUsePrivateApi,
      router,
      back,
      queryClient,
    },
  );

  // CrowdSource ownership stays where it was: the handlers decide whether the
  // flow is offered at all, and an author never notes their own post.
  const noteSheets = createCommunityNoteSheets({ router, handlers: noteHandlers });
  const communityNoteAction =
    noteSheets.canWrite && !isOwner
      ? [
          {
            icon: <RiTeamLine width={20} height={20} fill={theme.colors.textSecondary} />,
            label: t('communityNotes.menu.add', { defaultValue: 'Add community note' }),
            onPress: () => noteSheets.openWriteFlow(post),
          },
        ]
      : [];

  // First in the menu of a boosted post: who paid for it and why it is shown.
  const { paidPromotion } = post;
  const postInfoAction = paidPromotion
    ? [
        {
          icon: <RiInformationLine width={20} height={20} fill={theme.colors.textSecondary} />,
          label: t('promotion.postInfo'),
          onPress: () => openPostBoostInfo(paidPromotion),
        },
      ]
    : [];

  const groups: PostMenuEntry[][] = [
    postInfoAction,
    actions.insightsAction,
    actions.saveActionGroup,
    actions.stopSharingAction,
    actions.deleteAction,
    actions.articleAction,
    actions.sourcesAction,
    actions.addToListAction,
    communityNoteAction,
    actions.communityModerationAction,
    actions.muteReportAction,
    actions.copyLinkAction,
  ].filter((group) => group.length > 0);

  return (
    <DropdownMenuContent label={t('postActions.title', { defaultValue: 'Post options' })}>
      {groups.map((group, index) => (
        <Fragment key={group[0].label}>
          {index > 0 ? <DropdownMenuSeparator /> : null}
          <DropdownMenuGroup>
            {group.map((entry) =>
              'submenu' in entry ? (
                <DropdownMenuSub key={entry.label}>
                  <DropdownMenuSubTrigger leading={entry.icon}>
                    {entry.label}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent label={entry.label}>
                    {entry.submenu}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ) : (
                <DropdownMenuItem
                  key={entry.label}
                  leading={entry.icon}
                  variant={entry.color ? 'destructive' : 'default'}
                  onPress={entry.onPress}
                >
                  {entry.label}
                </DropdownMenuItem>
              ),
            )}
          </DropdownMenuGroup>
        </Fragment>
      ))}
    </DropdownMenuContent>
  );
}
