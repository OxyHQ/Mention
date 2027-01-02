import { ProfileHoverCard } from '@/components/ProfileHoverCard';
import { lazy, Suspense, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAskGemie } from '@gemies/sdk/ask/lean';
import { LazyGemieAvatarIcon } from '@/components/navigation/LazyGemieAvatarIcon';
import { EngagementAction } from '@oxy.so/bloom/engagement-bar';
import { Avatar } from '@oxy.so/bloom/avatar';
import { Button } from '@oxy.so/bloom/button';
import { RiFileTextLine } from '@oxy.so/bloom/icons/RiFileTextLine';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { useAuth } from '@oxy.so/services/ui/client';
import { useCanPost } from '@/hooks/useCanPost';
import type { HydratedPost } from '@mention/shared-types';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import Feed from '@/components/Feed/Feed';
import { ReplyThreadContext } from '@/components/Feed/replyThread';
import { usePostInteractions } from '@/components/Feed/postInteractions';
import { showRepostMenu } from '@/components/Feed/showRepostMenu';
import { FollowButton } from '@/components/FollowButton';
import PostActions from '@/components/Post/PostActions';
import { BoostAction } from '@/components/Post/Boost/BoostAction';
import { CompactReplyComposer } from '@/components/Post/CompactReplyComposer';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { LinkifiedText } from '@/components/common/LinkifiedText';
import { Link, useRouter } from '@/lib/navigation/router';
import { LinkSurface } from '@/components/common/LinkSurface';
import { usePostSelector } from '@/stores/postsStore';
import { useWatchSave } from '@/components/watch/useWatchSave';
import {
  videoPublicationDate,
  watchVideoText,
  videoViewCount,
  WATCH_DESCRIPTION_PREVIEW,
} from './videoMetadata';
import {
  isVideoWarned,
  useRevealedVideos,
  videoConsentKey,
  videoContentWarning,
} from './videoWarning';
import { postAcceptsReplies } from '@/utils/postReplies';
import { formatDuration } from '@/utils/formatDuration';
import { postPermalink } from '@/utils/postPermalink';
import { WatchDownload } from './WatchDownload';
import { WatchShareMenu } from './WatchShareMenu';
import { WatchCaptionsToggle } from './WatchCaptionsToggle';
import { postCaptions, postDuration, type WatchClock } from './watchMedia';

const WatchTranscript = lazy(() => import('./WatchTranscript'));

export function WatchVideoDetails({
  post,
  actionsOnly = false,
  clock,
}: {
  post: HydratedPost;
  actionsOnly?: boolean;
  clock?: WatchClock;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const { user, canUsePrivateApi } = useAuth();
  const { ask } = useAskGemie();
  const canPost = useCanPost();
  const router = useRouter();
  const interactions = usePostInteractions();
  const current = usePostSelector(post.id) ?? post;
  const save = useWatchSave(current, interactions);
  const { engagement, viewerState } = current;
  const [showReplies, setShowReplies] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const consent = videoConsentKey(post.id, user?.id);
  const revealed = useRevealedVideos((state) => state.ids.has(consent));
  // Until the reader opens it, the warning stands in for the author's words.
  const concealed = !revealed && isVideoWarned(post);
  const [transcript, setTranscript] = useState<WatchClock | null>(null);
  const captions =
    !actionsOnly && !concealed && clock ? postCaptions(post, clock.mediaIndex) : undefined;
  const reading = !!clock && transcript === clock;
  const { heading, description } = concealed
    ? { heading: videoContentWarning(post), description: '' }
    : watchVideoText(post.content.title, post.content.text);
  const canExpand = Boolean(
    description &&
      (description.length > WATCH_DESCRIPTION_PREVIEW || description.split('\n').length > 3),
  );
  const title = heading || t('videos.reel', { defaultValue: 'Video' });
  const handle = getNormalizedUserHandle(post.user);
  const author = post.user.name?.displayName || (handle ? `@${handle}` : '');
  const profile = profileHrefForUser(post.user, 'watch');

  const { relative, absolute } = videoPublicationDate(post.metadata.createdAt, locale);
  const views = videoViewCount(t, locale, engagement.views);
  // The player's clock drops the total length when it is narrow, so it is said here.
  const duration = clock && postDuration(post, clock.mediaIndex);
  const metadata = [views, relative, duration && formatDuration(duration)]
    .filter(Boolean)
    .join(' · ');
  const byline = (
    <>
      <ProfileHoverCard username={handle ?? undefined} style={{ alignSelf: 'center' }}>
        <Avatar source={post.user.avatar ?? undefined} size={36} variant={MEDIA_VARIANT_AVATAR} />
      </ProfileHoverCard>
      <View className="min-w-0 flex-1">
        <ProfileHoverCard username={handle ?? undefined} style={{ maxWidth: '100%' }}>
          <Text numberOfLines={1} className="text-sm font-semibold text-foreground">
            {author}
          </Text>
        </ProfileHoverCard>
        {handle && author !== `@${handle}` ? (
          <ProfileHoverCard username={handle} style={{ maxWidth: '100%' }}>
            <Text numberOfLines={1} className="text-xs text-muted-foreground">
              @{handle}
            </Text>
          </ProfileHoverCard>
        ) : null}
      </View>
    </>
  );

  return (
    <View className="gap-3" testID="watch-video-details">
      {!actionsOnly && (
        <>
          <Text
            accessibilityRole="header"
            numberOfLines={concealed || post.content.title?.trim() ? undefined : 3}
            className="text-[22px] font-bold leading-7 text-foreground"
          >
            {title}
          </Text>
          {author ? (
            <View className="flex-row items-center gap-2">
              {profile ? (
                <Link href={profile} asChild>
                  <LinkSurface
                    accessibilityRole="link"
                    className="min-w-0 flex-1 flex-row items-center gap-2.5 py-1"
                  >
                    {byline}
                  </LinkSurface>
                </Link>
              ) : (
                <View className="min-w-0 flex-1 flex-row items-center gap-2.5 py-1">{byline}</View>
              )}
              {post.user.id && post.user.id !== user?.id ? (
                <FollowButton userId={post.user.id} username={handle ?? undefined} size="sm" />
              ) : null}
            </View>
          ) : null}
        </>
      )}
      <View className="flex-row flex-wrap items-center gap-2">
        {/* Large counters and translated labels may exceed a phone's width.
          Let the row scroll rather than squeezing Save over the prior action. */}
        <ScrollView
          horizontal
          testID="watch-video-actions"
          showsHorizontalScrollIndicator={false}
          style={{ marginHorizontal: -8, flexGrow: 0, flexShrink: 1 }}
          contentContainerStyle={{ paddingHorizontal: 8, alignItems: 'center' }}
        >
          <PostActions
            presentation="watch"
            t={t}
            engagement={{
              likes: engagement.likes,
              replies: engagement.replies,
              boosts: engagement.reposts,
            }}
            isLiked={viewerState.isLiked}
            isBoosted={viewerState.isReposted}
            isSaved={save.saved}
            onLike={() => {
              if (!interactions.requireSession()) return false;
              void interactions.toggleLike(current, 'videos');
              return true;
            }}
            onReply={
              (canPost && postAcceptsReplies(current)) || (engagement.replies ?? 0) > 0
                ? () => setShowReplies((open) => !open)
                : undefined
            }
            onRepost={() => {
              if (!interactions.requireSession()) return;
              showRepostMenu({
                isBoosted: Boolean(viewerState.isReposted),
                quotesDisabled: !canPost || Boolean(current.metadata.quotesDisabled),
                t,
                onRepost: () => void interactions.toggleRepost(current, 'videos'),
                onQuote: () =>
                  router.push({ pathname: '/compose', params: { quotePostId: post.id } }),
              });
            }}
            onSave={save.open}
            onShare={() => interactions.share(current)}
            shareAction={
              clock && (
                <WatchShareMenu
                  key={clock.mediaIndex}
                  postId={post.id}
                  title={title}
                  clock={clock}
                />
              )
            }
            postId={current.id}
            promotionAction={
              current.promotionBarred ? undefined : (
                <BoostAction
                  postId={current.id}
                  authorId={current.user.id}
                  balance={current.promotionBalance}
                  promotion={current.paidPromotion}
                />
              )
            }
            onSendInAllo={() => interactions.sendInAllo(current)}
            extraAction={
              !actionsOnly && !concealed ? (
                <EngagementAction
                  icon={LazyGemieAvatarIcon}
                  accessibilityLabel={t('videos.askGemies')}
                  onPress={() =>
                    ask(undefined, {
                      text: t('videos.askGemiesPrompt', { title, link: postPermalink(post.id) }),
                    })
                  }
                />
              ) : undefined
            }
          />
        </ScrollView>
        {!actionsOnly && !concealed && clock && canUsePrivateApi && user?.id ? (
          <WatchDownload
            key={`${user.id}:${post.id}:${clock.mediaIndex}`}
            viewerId={user.id}
            postId={post.id}
            mediaIndex={clock.mediaIndex}
          />
        ) : null}
        <WatchCaptionsToggle captions={captions} />
        {clock && captions?.length ? (
          <Button
            testID="watch-transcript"
            leadingIcon={RiFileTextLine}
            appearance="subtle"
            tone="neutral"
            size="sm"
            pressed={reading}
            onPress={() => setTranscript(reading ? null : clock)}
          >
            {t('watch.transcript.title')}
          </Button>
        ) : null}
      </View>
      {!actionsOnly && (metadata || description) ? (
        <View className="gap-2 rounded-xl bg-muted p-3">
          {metadata ? (
            <Text testID="watch-video-metadata" className="text-sm font-semibold text-foreground">
              {metadata}
            </Text>
          ) : null}
          {description ? (
            <View className="gap-1" testID="watch-video-description">
              <LinkifiedText
                text={description}
                numberOfLines={expanded || !canExpand ? undefined : 3}
                className="text-sm leading-5 text-foreground"
              />
              {expanded && absolute && absolute !== relative ? (
                <Text className="text-xs text-muted-foreground">{absolute}</Text>
              ) : null}
              {canExpand ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  onPress={() => setExpanded((value) => !value)}
                >
                  <Text className="text-xs font-semibold text-foreground">
                    {expanded
                      ? t('common.showLess', { defaultValue: 'Show less' })
                      : t('common.showMore', { defaultValue: 'Show more' })}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
      {reading && captions?.length ? (
        <Suspense fallback={<Text accessibilityLiveRegion="polite">{t('common.loading')}</Text>}>
          <WatchTranscript clock={clock} captions={captions} onClose={() => setTranscript(null)} />
        </Suspense>
      ) : null}
      {showReplies ? (
        <View className="gap-3 border-t border-border pt-3" testID="watch-video-replies">
          <View className="flex-row items-center justify-between">
            <Text accessibilityRole="header" className="text-base font-semibold text-foreground">
              {t('videos.replies')}
            </Text>
            <Button
              size="sm"
              appearance="subtle"
              tone="neutral"
              onPress={() => setShowReplies(false)}
            >
              {t('common.close')}
            </Button>
          </View>
          {user && canPost && postAcceptsReplies(current) ? (
            <CompactReplyComposer key={user.id} postId={post.id} />
          ) : null}
          <ReplyThreadContext.Provider value={current}>
            <Feed
              type="replies"
              filters={{ postId: post.id, parentPostId: post.id }}
              scrollEnabled={Platform.OS === 'web'}
              hideHeader
            />
          </ReplyThreadContext.Provider>
        </View>
      ) : null}
    </View>
  );
}
