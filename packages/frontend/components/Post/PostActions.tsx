import React from 'react';
import { usePostQuickSend } from './postQuickSend';
import { MenuPressBoundary } from '@/components/ui/MenuPressBoundary';
import { Button } from '@oxy.so/bloom/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@oxy.so/bloom/dropdown-menu';
import { OxyEyeOff } from '@oxy.so/bloom/icons/OxyEyeOff';
import { OxyDotsHorizontal } from '@oxy.so/bloom/icons/OxyDotsHorizontal';
import { OxyInformation } from '@oxy.so/bloom/icons/OxyInformation';
import type { TFunction } from 'i18next';
import type { AccessibilityActionEvent } from 'react-native';
import { EngagementAction, EngagementBar } from '@oxy.so/bloom/engagement-bar';
import { RiBarChartBoxLine } from '@oxy.so/bloom/icons/RiBarChartBoxLine';
import { BookmarkFillIcon } from '@oxy.so/bloom/icons/BookmarkFillIcon';
import { BookmarkIcon } from '@oxy.so/bloom/icons/BookmarkIcon';
import { ReplyIcon } from '@oxy.so/bloom/icons/ReplyIcon';
import { LikeFillIcon } from '@oxy.so/bloom/icons/LikeFillIcon';
import { LikeIcon } from '@oxy.so/bloom/icons/LikeIcon';
import { RepostIcon } from '@oxy.so/bloom/icons/RepostIcon';
import { OxySendPlane } from '@oxy.so/bloom/icons/OxySendPlane';
import { RiTranslate2 } from '@oxy.so/bloom/icons/RiTranslate2';
import { ShareIcon } from '@oxy.so/bloom/icons/ShareIcon';

import { formatCompactNumber } from '@/utils/formatNumber';

/** Only what the bar itself renders. Counts it does not show (quotes, views) live on <PostDetailStats>. */
interface Engagement {
  replies: number | null;
  likes: number | null;
  /**
   * Shown beside the boost icon, like the like count beside the heart. The bar
   * used to show likes and saves and leave boosts blank, so a post boosted once
   * read as a post nobody had boosted (OxyHQ/Mention#1140).
   */
  boosts?: number | null;
  saves?: number | null;
}

interface Props {
  presentation?: 'post' | 'video' | 'watch';
  t: TFunction;
  engagement: Engagement;
  isLiked?: boolean;
  isBoosted?: boolean;
  isSaved?: boolean;
  /**
   * Omitted on a post that takes no replies — the server refused them (a channel
   * account's post, an audience the viewer is outside of) or the author set
   * `replyPermission: ['nobody']` — and the button is then not rendered rather
   * than rendered dead. The caller derives that from the POST
   * (`postAcceptsReplies`), never from a flag threaded down through `PostItem`.
   */
  onReply?: () => void;
  onRepost: () => void;
  /** Returning false rejects the like: no haptic and no animation follow. */
  onLike: () => boolean | undefined;
  onSave: () => void;
  onShare: () => void;
  onShowLess?: () => void;
  /** A screen may anchor a share menu in place of the default one-tap action. */
  shareAction?: React.ReactElement;
  /**
   * Send the post to someone in Allo — Instagram's paper plane. Mention has no
   * chat of its own, so this hands the post's link to Allo's share picker.
   */
  onSendInAllo?: () => void;
  /** One screen-specific action after Share, rendered inside the same Bloom bar. */
  extraAction?: React.ReactElement;
  onInsightsPress?: () => void;
  /**
   * Translate into the reader's own language, or undo it. Absent for a post
   * already written in that language — translating it would do nothing, so it
   * gets no icon rather than a dead one.
   */
  onTranslate?: () => void;
  /**
   * Read this post in some OTHER language. Reached by a long press on the same
   * icon, and — because a long press is neither discoverable nor operable by a
   * screen reader — by the `translateTo` accessibility action beside it.
   */
  onTranslateLongPress?: () => void;
  isTranslated?: boolean;
  isTranslating?: boolean;
  postId?: string;
  clipIndex?: number;
  /** The Boost button, right after Repost: on a boosted post its amount is the paid disclosure. */
  promotionAction?: React.ReactNode;
  /** The video menu's "Post info" entry, offered for a boosted post. */
  onPostInfo?: () => void;
}

const PostActions: React.FC<Props> = ({
  t,
  presentation = 'post',
  engagement,
  isLiked,
  isBoosted: isReposted,
  isSaved,
  onReply,
  onRepost,
  onLike,
  onSave,
  onShare,
  onShowLess,
  shareAction,
  onSendInAllo,
  postId,
  clipIndex,
  promotionAction,
  onPostInfo,
  extraAction,
  onInsightsPress,
  onTranslate,
  onTranslateLongPress,
  isTranslated,
  isTranslating,
}) => {
  const sendLabel = t('videos.sendInAllo');
  const quickSend = usePostQuickSend(postId, sendLabel, clipIndex);
  const likes = engagement?.likes ?? 0;
  const video = presentation === 'video';
  const watch = presentation === 'watch';
  const save = (
    <EngagementAction
      icon={BookmarkIcon}
      activeIcon={BookmarkFillIcon}
      accessibilityLabel={t('postActions.save')}
      count={video ? undefined : engagement?.saves}
      active={!!isSaved}
      onPress={onSave}
    />
  );

  // One action definition: posts use the horizontal bar, immersive videos its vertical presentation.
  return (
    <EngagementBar
      formatCount={formatCompactNumber}
      orientation={video ? 'vertical' : 'horizontal'}
      size={video ? 'lg' : 'md'}
      tone={video ? 'onImage' : undefined}
      showZeroCounts={video}
      trailing={
        video ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild label={t('videos.more')}>
              <Button
                iconOnly
                appearance="plain"
                tone="neutral"
                size="lg"
                iconSize={28}
                leadingIcon={OxyDotsHorizontal}
                accessibilityLabel={t('videos.more')}
              />
            </DropdownMenuTrigger>
            <MenuPressBoundary>
              <DropdownMenuContent label={t('videos.more')}>
                <DropdownMenuItem leading={<ShareIcon size="sm" />} onPress={onShare}>
                  {t('videos.share')}
                </DropdownMenuItem>
                {onPostInfo ? (
                  <DropdownMenuItem leading={<OxyInformation size="sm" />} onPress={onPostInfo}>
                    {t('promotion.postInfo')}
                  </DropdownMenuItem>
                ) : null}
                {onShowLess ? (
                  <DropdownMenuItem
                    leading={<OxyEyeOff width={20} height={20} />}
                    onPress={onShowLess}
                  >
                    {t('postActions.lessLikeThis')}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </MenuPressBoundary>
          </DropdownMenu>
        ) : watch ? undefined : (
          <>
            {save}
            {onTranslate ? (
              <EngagementAction
                icon={RiTranslate2}
                accessibilityLabel={t('compose.languages.overwriteConfirm')}
                active={!!isTranslated}
                busy={isTranslating}
                onPress={onTranslate}
                // The icon's SECOND job — reading the post in some other language —
                // hangs off a long press, which no screen reader performs, so the
                // accessibility action carries the same call. Both arrive together
                // or not at all: an advertised action that does nothing is worse
                // than an absent one.
                {...(onTranslateLongPress
                  ? {
                      onLongPress: onTranslateLongPress,
                      accessibilityActions: [
                        { name: 'translateTo', label: t('postActions.readInAnotherLanguage') },
                      ],
                      onAccessibilityAction: (event: AccessibilityActionEvent) => {
                        if (event.nativeEvent.actionName === 'translateTo') onTranslateLongPress();
                      },
                    }
                  : null)}
              />
            ) : null}
            {onInsightsPress ? (
              <EngagementAction
                icon={RiBarChartBoxLine}
                accessibilityLabel={t('postActions.insights')}
                onPress={onInsightsPress}
              />
            ) : null}
          </>
        )
      }
    >
      <EngagementAction
        icon={LikeIcon}
        activeIcon={LikeFillIcon}
        accessibilityLabel={t('videos.like')}
        count={likes}
        active={!!isLiked}
        tone="error"
        popOnActivate
        rollCount
        onPress={onLike}
      />
      {onReply ? (
        <EngagementAction
          icon={ReplyIcon}
          accessibilityLabel={t('common.reply')}
          count={engagement?.replies}
          onPress={onReply}
        />
      ) : null}
      <EngagementAction
        icon={RepostIcon}
        accessibilityLabel={t('post.repostOptions')}
        count={engagement?.boosts}
        active={!!isReposted}
        tone="success"
        onPress={onRepost}
      />
      {promotionAction}
      {onSendInAllo ? (
        <EngagementAction
          icon={OxySendPlane}
          accessibilityLabel={sendLabel}
          quickSend={quickSend}
          onPress={onSendInAllo}
        />
      ) : null}
      {video && save}
      {!video &&
        (shareAction ?? (
          <EngagementAction
            icon={ShareIcon}
            accessibilityLabel={t('videos.share')}
            quickSend={quickSend}
            onPress={onShare}
          />
        ))}
      {extraAction}
      {watch && save}
    </EngagementBar>
  );
};

// Mounted once per feed row. Memoized so an unrelated re-render of a sibling row
// (or the parent feed) does not re-render every action bar — effective because
// PostItem now hands it a stable `engagement` object and memoized callbacks.
export default React.memo(PostActions);
