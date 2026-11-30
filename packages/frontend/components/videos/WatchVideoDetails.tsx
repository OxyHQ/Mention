import { useEffect, useState } from 'react';
import { Pressable } from 'react-native';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { useAuth } from '@oxy.so/services/ui/client';
import type { HydratedPost } from '@mention/shared-types';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import Feed from '@/components/Feed/Feed';
import { usePostInteractions } from '@/components/Feed/postInteractions';
import { showRepostMenu } from '@/components/Feed/showRepostMenu';
import { FollowButton } from '@/components/FollowButton';
import PostActions from '@/components/Post/PostActions';
import { CompactReplyComposer } from '@/components/Post/CompactReplyComposer';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { LinkifiedText } from '@/components/common/LinkifiedText';
import { Link, useRouter } from '@/lib/navigation/router';
import { usePostSelector } from '@/stores/postsStore';
import { WatchVideoRailFrame } from './WatchPlayerSurface';
import { videoPublicationDate, videoTitleText, videoViewCount } from './videoMetadata';
import { useRevealedVideos } from './videoWarning';
import { postAcceptsReplies } from '@/utils/postReplies';
import { postContentWarning } from '@/utils/postWarning';

import { Avatar as LAvatar, Button as LButton, Embed, HStack, RawText, Text as LText, VStack, toElement } from '@oxy.so/bloom-language';

const useWatchDetails = create<{ post?: HydratedPost }>(() => ({}));

export function usePublishWatchDetails(post: HydratedPost | null | undefined, enabled: boolean) {
  useEffect(() => {
    if (!post || !enabled) return;
    useWatchDetails.setState({ post });
    return () => {
      if (useWatchDetails.getState().post === post) useWatchDetails.setState({ post: undefined });
    };
  }, [post, enabled]);
}

export function WatchVideoRail() {
  const post = useWatchDetails((state) => state.post);
  return post ? (
    <WatchVideoRailFrame postId={post.id}>
      <WatchVideoDetails key={post.id} post={post} />
    </WatchVideoRailFrame>
  ) : null;
}

export function WatchVideoDetails({ post }: { post: HydratedPost }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const { user } = useAuth();
  const router = useRouter();
  const interactions = usePostInteractions();
  const current = usePostSelector(post.id) ?? post;
  const { engagement, viewerState } = current;
  const [showReplies, setShowReplies] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const revealed = useRevealedVideos((state) => state.ids.has(post.id));
  // Until the reader opens it, the warning stands in for the author's words.
  const warning = revealed ? '' : postContentWarning(post);
  const description = warning ? undefined : post.content.text?.trim();
  const caption = videoTitleText(description?.split('\n')[0]);
  const writtenTitle = warning || videoTitleText(post.content.title);
  const canExpand = Boolean(
    description && (description.length > 110 || description.split('\n').length > 3),
  );
  const title = writtenTitle || caption || t('videos.reel', { defaultValue: 'Video' });
  const handle = getNormalizedUserHandle(post.user);
  const author = post.user.name?.displayName || (handle ? `@${handle}` : '');
  const profile = profileHrefForUser(post.user);
  const { relative, absolute } = videoPublicationDate(post.metadata.createdAt, locale);
  const views = videoViewCount(t, locale, engagement.views);
  const metadata = [views, relative].filter(Boolean).join(' · ');
  const byline = (
    <>
      {toElement(LAvatar(post.user.avatar ?? undefined, { variant: MEDIA_VARIANT_AVATAR }).size('lg'))}
      {toElement(VStack(RawText(author).font('14').leading('20px').weight('semibold').foreground('foreground').lines(1), handle && author !== `@${handle}` ? RawText('@', handle).font('xs').leading('16px').foreground('muted').lines(1) : null).frame({ minWidth: 'none' }).flex('1'))}
    </>
  );

  return toElement(VStack(RawText(title).font('2xl').weight('bold').leading('28px').foreground('foreground').role('header').lines(writtenTitle ? undefined : 3), metadata ? RawText(metadata).font('14').leading('20px').weight('medium').foreground('muted').testID('watch-video-metadata') : null, description && (!writtenTitle || videoTitleText(description) !== writtenTitle) ? VStack(Embed(<LinkifiedText
    text={description}
    numberOfLines={expanded || !canExpand ? undefined : 3}
    className="text-sm leading-5 text-foreground"
  />), expanded && absolute && absolute !== relative ? RawText(absolute).font('xs').leading('16px').foreground('muted') : null, canExpand ? VStack(RawText(expanded
    ? t('common.showLess', { defaultValue: 'Show less' })
    : t('common.showMore', { defaultValue: 'Show more' })).font('xs').leading('16px').weight('semibold').foreground('foreground')).role('button').accessibilityState({ expanded }).onPress(() => setExpanded((value) => !value)) : null).spacing('xs').testID('watch-video-description') : null, author ? HStack(Embed(profile ? (
    <Link href={profile} asChild>
      <Pressable
        accessibilityRole="link"
        className="min-w-0 flex-1 flex-row items-center gap-2.5 py-1"
      >
        {byline}
      </Pressable>
    </Link>
  ) : (
    toElement(HStack(Embed(byline)).padding('vertical', 'xs').frame({ minWidth: 'none' }).flex('1').align('center').spacing('10'))
  )), Embed(post.user.id && post.user.id !== user?.id ? (
    <FollowButton userId={post.user.id} username={handle ?? undefined} size="sm" />
  ) : null)).align('center').spacing('sm') : null, VStack(Embed(<PostActions
    t={t}
    engagement={{
      likes: engagement.likes,
      replies: engagement.replies,
      boosts: engagement.reposts,
      saves: engagement.saves,
    }}
    isLiked={viewerState.isLiked}
    isDownvoted={viewerState.isDownvoted}
    isBoosted={viewerState.isReposted}
    isSaved={viewerState.isSaved}
    onLike={() => {
      if (!interactions.requireSession()) return false;
      void interactions.toggleLike(current, 'videos');
      return true;
    }}
    onDownvote={() => void interactions.toggleDownvote(current)}
    onReply={
      postAcceptsReplies(current) || (engagement.replies ?? 0) > 0
        ? () => setShowReplies((open) => !open)
        : undefined
    }
    onRepost={() => {
      if (!interactions.requireSession()) return;
      showRepostMenu({
        isBoosted: Boolean(viewerState.isReposted),
        quotesDisabled: Boolean(current.metadata.quotesDisabled),
        onRepost: () => void interactions.toggleRepost(current, 'videos'),
        onQuote: () =>
          router.push({ pathname: '/compose', params: { quotePostId: post.id } }),
      });
    }}
    onSave={() => void interactions.toggleSave(current, 'videos')}
    onShare={() => interactions.share(current)}
    onSendInAllo={() => interactions.sendInAllo(post.id)}
  />)).testID('watch-video-actions'), showReplies ? VStack(HStack(RawText(t('videos.replies')).font('16').leading('normal').weight('semibold').foreground('foreground').role('header'), LButton(LText(t('common.close'))).size('sm').style('subtle').tint('neutral').onPress(() => setShowReplies(false))).align('center').justify('between'), Embed(user && postAcceptsReplies(current) ? (
    <CompactReplyComposer key={user.id} postId={post.id} />
  ) : null), Embed(<Feed type="replies" filters={{ postId: post.id, parentPostId: post.id }} hideHeader />)).padding('top', 'md').border('border', 'thin', 'top').spacing('md').testID('watch-video-replies') : null).spacing('md').testID('watch-video-details'));
}
