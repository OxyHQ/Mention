import { DetailSkeleton, ListSkeleton } from '@/components/loading/ContentSkeleton';
import { SupervisedFeatureGate } from '@/components/SupervisedFeatureGate';
import React, { useState, useCallback, useMemo } from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@oxy.so/bloom/button';
import { RiEditBoxLine } from '@oxy.so/bloom/icons/RiEditBoxLine';
import { RiGroupLine } from '@oxy.so/bloom/icons/RiGroupLine';
import { RiHashtag } from '@oxy.so/bloom/icons/RiHashtag';
import { RiMoreFill } from '@oxy.so/bloom/icons/RiMoreFill';
import { RiPushpinFill } from '@oxy.so/bloom/icons/RiPushpinFill';
import { RiPushpinLine } from '@oxy.so/bloom/icons/RiPushpinLine';
import { RiShare2Line } from '@oxy.so/bloom/icons/RiShare2Line';
import { useRouter, useLocalSearchParams } from '@/lib/navigation/router';
import { useTheme } from '@oxy.so/bloom/theme';
import { useScreenBack } from '@oxy.so/bloom/screen';
import { customFeedsService, type CustomFeedDetail } from '@/services/customFeedsService';
import { useFeedPreferences } from '@/hooks/useFeedPreferences';
import { useAuth } from '@oxy.so/services/ui/client';
import { ProfileCard } from '@/components/ProfileCard';
import Feed from '@/components/Feed/Feed';
import { Avatar } from '@oxy.so/bloom/avatar';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';

import { formatCompactNumber } from '@/utils/formatNumber';
import { shareLink } from '@/utils/shareLink';
import { Rating, RatingInput } from '@oxy.so/bloom/rating';
import { EmptyState } from '@/components/common/EmptyState';
import { toast } from '@oxy.so/bloom/toast';
import {
  Dialog,
  useDialogControl,
  type DialogAction,
  type DialogControlProps,
} from '@oxy.so/bloom/dialog';
import { useTranslation } from 'react-i18next';
import { FeedSubscribeButton } from '@/components/FeedSubscribeButton';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { ProfileHoverCard } from '@/components/ProfileHoverCard';
import type { PostUser } from '@mention/shared-types';
import { displayNameOrHandle } from '@/utils/displayName';
import { WEB_BASE_URL } from '@/config';
import { logger } from '@oxy.so/core/logger';
import { publicQueryKeys, viewerQueryKeys } from '@/lib/viewerQueryKeys';

import { Avatar as LAvatar, Button as LButton, Divider as LDivider, Embed, Group, HStack, Header, Icon, RawText, ScrollView, Text as LText, VStack, toElement } from '@oxy.so/bloom-language';
import { TabItem, Tabs as LTabs } from '@oxy.so/bloom-language/containers';
import { TextEditor } from '@oxy.so/bloom-language/inputs';
import { Dialog as LDialog } from '@oxy.so/bloom-language/overlays';
import { screen } from '@oxy.so/bloom-language/router';

type FeedTab = 'recent' | 'profiles' | 'topics' | 'reviews';

/** Reviews per page in the reviews tab. */
const REVIEWS_PAGE_SIZE = 20;

/** The owner/member identity the feed routes embed: the canonical Oxy user. */
type FeedProfile = PostUser;

/** `@handle` for a feed's owner/member, or an empty string when it has none. */
function profileHandle(profile: FeedProfile | null | undefined): string {
  if (!profile) return '';
  const handle = getNormalizedUserHandle(profile);
  return handle ? `@${handle}` : '';
}

const TABS_CONFIG = [
  { id: 'recent', labelKey: 'feeds.detail.tabs.recent' },
  { id: 'profiles', labelKey: 'feeds.detail.tabs.profiles' },
  { id: 'topics', labelKey: 'feeds.detail.tabs.topics' },
  { id: 'reviews', labelKey: 'feeds.detail.tabs.reviews' },
];

// Compact header bar matching Bluesky's ProfileFeedHeader
const FeedHeaderBar = React.memo(function FeedHeaderBar({
  feed,
  subscriberCount,
  isSubscribed,
  isSubscribing,
  onToggleSubscribe,
  isPinned,
  onTogglePin,
  onOpenInfo,
}: {
  feed: CustomFeedDetail;
  subscriberCount: number;
  isSubscribed: boolean;
  isSubscribing: boolean;
  onToggleSubscribe: () => void;
  isPinned: boolean;
  onTogglePin: () => void;
  onOpenInfo: () => void;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  const back = useScreenBack();
  const creatorHandle = profileHandle(feed.owner);
  // The bare handle (no `@`) the hover preview resolves; `creatorHandle` is the
  // display form.
  const ownerHandle = getNormalizedUserHandle(feed.owner) ?? undefined;

  return toElement(Header(Embed(<Pressable
    className="flex-1 flex-row items-center gap-2.5 py-1 px-1"
    onPress={onOpenInfo}
    accessibilityRole="button"
    accessibilityLabel="Open feed info"
  >
    {({ pressed }) => (
      <>
        <View
          style={[headerStyles.pressHighlight, pressed && { opacity: 1 }]}
          className="bg-muted"
        />
        {toElement(LAvatar(feed.coverImage, { variant: MEDIA_VARIANT_AVATAR }).size('lg'))}
        {toElement(VStack(RawText(feed.title).font('md').weight('bold').leading('easy').foreground('foreground').lines(2), HStack(Embed(creatorHandle ? (
          <ProfileHoverCard username={ownerHandle}>
            {toElement(RawText(creatorHandle).font('14').leading('easy').foreground('muted').shrink('normal').lines(1))}
          </ProfileHoverCard>
        ) : null), HStack(Icon(RiGroupLine).size('xs').foreground('muted'), RawText(formatCompactNumber(subscriberCount)).font('14').leading('easy').foreground('muted').lines(1)).align('center').spacing('2xs')).align('center').spacing('6')).flex('1'))}
        {toElement(Icon(RiMoreFill).size('18').foreground('muted'))}
      </>
    )}
  </Pressable>)).onBack(back).backLabel(t('common.back', { defaultValue: 'Back' })).toolbar(Embed(<>
    {/* Subscribing to a feed IS liking it: one `FeedLike` row, the same
    subscription the marketplace and the saved-feeds list read. */}
    <FeedSubscribeButton
      isSubscribed={isSubscribed}
      isSubscribing={isSubscribing}
      onPress={onToggleSubscribe}
    />

    <Button
      appearance="subtle"
      tone="neutral"
      iconOnly
      icon={
        isPinned ? (
          toElement(Icon(RiPushpinFill).size('md').foreground('primary'))
        ) : (
          toElement(Icon(RiPushpinLine).size('md').foreground('foreground'))
        )
      }
      onPress={onTogglePin}
      accessibilityLabel={isPinned ? 'Unpin feed' : 'Pin feed'}
    />
  </>)).inPage());
});

// Feed info dialog content matching Bluesky's DialogInner
const FeedInfoContent = React.memo(function FeedInfoContent({
  feed,
  subscriberCount,
  isSubscribed,
  isSubscribing,
  isPinned,
  isOwner,
  onToggleSubscribe,
  onTogglePin,
  onEdit,
  onShare,
  onClose,
}: {
  feed: CustomFeedDetail;
  subscriberCount: number;
  isSubscribed: boolean;
  isSubscribing: boolean;
  isPinned: boolean;
  isOwner: boolean;
  onToggleSubscribe: () => void;
  onTogglePin: () => void;
  onEdit: () => void;
  onShare: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const { t } = useTranslation();
  const creatorHandle = profileHandle(feed.owner);

  return toElement(VStack(/* Avatar + title + share */ HStack(Embed(<Avatar source={feed.coverImage} size={48} variant={MEDIA_VARIANT_AVATAR} />), VStack(RawText(feed.title).font('24').weight('bold').leading('close').foreground('foreground').lines(2), creatorHandle ? RawText('By', ' ', RawText(creatorHandle).underline().foreground('muted').role('link').onPress(() => {
    onClose();
    router.push(`/${creatorHandle}`);
  })).font('14').leading('relaxed').foreground('muted') : null).flex('1').spacing('2xs'), LButton(Icon(RiShare2Line)).shape('circle').style('subtle').tint('neutral').onPress(onShare).label(t('videos.share', { defaultValue: 'Share' }))).align('center').spacing('14'), /* Description */ feed.description ? RawText(feed.description).font('16').leading('relaxed').foreground('foreground') : null, /* Subscriber tally — the same `FeedLike` records the subscribe pill writes. */ subscriberCount > 0 ? RawText(t('feeds.subscriberCount', { count: subscriberCount })).font('14').leading('20px').foreground('muted') : null, /* Action buttons */ HStack(Embed(<FeedSubscribeButton
    isSubscribed={isSubscribed}
    isSubscribing={isSubscribing}
    onPress={onToggleSubscribe}
  />), Embed(<Button
    style={{ flex: 1 }}
    appearance={isPinned ? 'solid' : 'subtle'}
    tone={isPinned ? 'accent' : 'neutral'}
    leadingIcon={isPinned ? RiPushpinFill : RiPushpinLine}
    onPress={onTogglePin}
  >
    {isPinned ? 'Unpin feed' : 'Pin feed'}
  </Button>)).padding('top', 'xs').spacing('10'), /* Owner-only edit */ isOwner ? LButton(Icon(RiEditBoxLine), LText('Edit feed')).style('subtle').tint('neutral').onPress(() => {
    onClose();
    onEdit();
  }) : null, /* Divider + report */ LDivider(), HStack(RawText('Something wrong? Let us know.').font('14').leading('20px').italic().foreground('muted'), LButton(LText('Report feed')).style('subtle').tint('neutral').size('sm').onPress(() => {
    toast('Report submitted', { type: 'info' });
    onClose();
  })).align('center').justify('between')).padding('horizontal', 'xl').padding('bottom', '3xl').padding('top', 'sm').spacing('lg'));
});

// Profiles tab
const ProfilesTab = React.memo(function ProfilesTab({ members }: { members: FeedProfile[] }) {
  if (members.length === 0) {
    return <EmptyState title="No profiles yet" illustration="discover" />;
  }

  return toElement(VStack(Embed(members.map((member) => (
    <ProfileCard key={member.id} profile={member} showFollowButton />
  )))).padding('all', 'lg').spacing('xs'));
});

// Topics tab
const TopicsTab = React.memo(function TopicsTab({ keywords }: { keywords: string[] }) {
  const theme = useTheme();

  if (keywords.length === 0) {
    return <EmptyState title="No topics yet" illustration="discover" />;
  }

  return toElement(VStack(Embed(keywords.map((keyword) => (
    <View key={keyword} style={[styles.topicRow, { borderBottomColor: theme.colors.border }]}>
      {toElement(VStack(Icon(RiHashtag).size('18').foreground('muted')).frame({ width: '4xl', height: '4xl' }).background('mutedFill').corner('infinite').align('center').justify('center'))}
      {toElement(RawText(keyword).font('16').leading('normal').weight('medium').foreground('foreground'))}
    </View>
  )))).padding('all', 'lg'));
});

// Write-review dialog. Opened and closed through `control`; the draft resets
// whenever it finishes closing (cancel, a drag down or a submit).
const WriteReviewDialog = React.memo(function WriteReviewDialog({
  control,
  onSubmit,
  submitting,
}: {
  control: DialogControlProps;
  onSubmit: (rating: number, text: string) => void;
  submitting: boolean;
}) {
  const { t } = useTranslation();
  const [rating, setRating] = useState<number | null>(null);
  const [text, setText] = useState('');

  const handleClosed = useCallback(() => {
    setRating(null);
    setText('');
  }, []);

  const actions = useMemo<DialogAction[]>(
    () => [
      { label: 'Cancel', color: 'cancel' },
      {
        label: 'Submit',
        disabled: rating === null,
        loading: submitting,
        shouldCloseOnPress: false,
        onPress: () => {
          if (rating !== null) onSubmit(rating, text);
        },
      },
    ],
    [rating, text, submitting, onSubmit],
  );

  return (
    <Dialog
      control={control}
      onClose={handleClosed}
      label="Write a Review"
      title="Write a Review"
      placement={{ base: 'bottom', md: 'center' }}
      actions={actions}
    >
      {toElement(VStack(VStack(Embed(<RatingInput value={rating} onChange={setRating} accessibilityLabel="Rating" />)).padding('vertical', 'xs').align('center'), TextEditor([text, setText]).placeholder(t('feeds.detail.reviewPlaceholder')).maxLength(500).rows(4)).spacing('lg'))}
    </Dialog>
  );
});

// Reviews tab
const ReviewsTab = React.memo(function ReviewsTab({ feedId }: { feedId: string }) {
  const theme = useTheme();
  const queryClient = useQueryClient();
  const reviewDialog = useDialogControl();

  const reviewsQueryKey = useMemo(() => publicQueryKeys.customFeedReviews(feedId), [feedId]);

  const reviewsQuery = useInfiniteQuery({
    queryKey: reviewsQueryKey,
    queryFn: ({ pageParam }) =>
      customFeedsService.getReviews(feedId, { page: pageParam, limit: REVIEWS_PAGE_SIZE }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined,
  });

  const reviews = useMemo(
    () => reviewsQuery.data?.pages.flatMap((page) => page.reviews) ?? [],
    [reviewsQuery.data],
  );

  const submitReview = useMutation({
    mutationFn: (input: { rating: number; reviewText: string }) =>
      customFeedsService.submitReview(feedId, {
        rating: input.rating,
        reviewText: input.reviewText.trim() || undefined,
      }),
    onSuccess: () => {
      reviewDialog.close();
      toast('Review submitted', { type: 'success' });
      void queryClient.invalidateQueries({ queryKey: reviewsQueryKey });
    },
    onError: (error) => {
      logger.warn('Failed to submit feed review', { error, feedId });
      toast('Failed to submit review', { type: 'error' });
    },
  });

  const { mutate: mutateReview, isPending: isSubmitting } = submitReview;
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = reviewsQuery;

  const handleSubmitReview = useCallback(
    (rating: number, reviewText: string) => {
      mutateReview({ rating, reviewText });
    },
    [mutateReview],
  );

  const handleLoadMore = useCallback(() => {
    if (isFetchingNextPage || !hasNextPage) return;
    void fetchNextPage();
  }, [isFetchingNextPage, hasNextPage, fetchNextPage]);

  if (reviewsQuery.isPending) {
    return <ListSkeleton />;
  }

  return toElement(VStack(LButton(Icon(RiEditBoxLine), LText('Write a Review')).style('outline').tint('neutral').onPress(() => reviewDialog.open()).margin('bottom', 'sm'), Embed(reviews.length === 0 ? (
    <EmptyState
      title="No reviews yet"
      subtitle="Be the first to leave a review"
      illustration="discover"
    />
  ) : (
    reviews.map((review) => {
      const reviewId = review.id || String(review._id);
      // Oxy owns identity: the reviewer's name is `name.displayName`, and an
      // unresolved reviewer degrades to their handle before "Anonymous".
      const reviewerHandle = profileHandle(review.reviewer);
      const reviewerName = displayNameOrHandle(
        review.reviewer?.name?.displayName,
        reviewerHandle || 'Anonymous',
      );
      const date = review.createdAt
        ? new Date(review.createdAt).toLocaleDateString(undefined, {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })
        : '';

      return (
        <View
          key={reviewId}
          style={[reviewStyles.reviewCard, { borderBottomColor: theme.colors.border }]}
        >
          {toElement(HStack(LAvatar(review.reviewer?.avatar ?? undefined, { variant: MEDIA_VARIANT_AVATAR }).size('lg'), VStack(RawText(reviewerName).font('md').weight('semibold').foreground('foreground').lines(1), HStack(Embed(<Rating
            variant="stars"
            size="sm"
            value={review.rating || 0}
            starColor={theme.colors.primary}
          />), date ? RawText(date).font('xs').leading('16px').foreground('muted') : null).align('center').spacing('sm')).flex('1').spacing('3')).align('start').spacing('10'))}
          {review.reviewText ? (
            toElement(RawText(review.reviewText).font('14').leading('20px').foreground('foreground'))
          ) : null}
        </View>
      );
    })
  )), Embed(hasNextPage && (
    toElement(LButton(LText('Load more reviews')).style('plain').tint('accent').loading(isFetchingNextPage).onPress(handleLoadMore).margin('vertical', 'md'))
  )), Embed(<WriteReviewDialog
    control={reviewDialog}
    onSubmit={handleSubmitReview}
    submitting={isSubmitting}
  />)).padding('all', 'lg').spacing('xs'));
});

const CustomFeedTimelineScreen = screen(function CustomFeedTimelineScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { t } = useTranslation();
  const back = useScreenBack();
  const { id } = useLocalSearchParams<{ id: string }>();
  const feedId = typeof id === 'string' ? id : '';
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { isPinned: isFeedPinned, pin, unpin } = useFeedPreferences();
  const [activeTab, setActiveTab] = useState<FeedTab>('recent');

  // The viewer identity is part of the key: `isLiked` is per-viewer, so a feed
  // fetched while a cold-boot SSO restore is still in flight must not keep
  // showing its anonymous "not subscribed" snapshot once the session lands.
  const feedQueryKey = useMemo(
    () => viewerQueryKeys.customFeed(user?.id, feedId),
    [feedId, user?.id],
  );

  const feedQuery = useQuery({
    queryKey: feedQueryKey,
    queryFn: () => customFeedsService.get(feedId),
    enabled: feedId.length > 0,
  });

  const feed = feedQuery.data ?? null;

  // The subscription state the WHOLE app reads: a `FeedLike` row (`isLiked`) and
  // the feed's subscriber tally (`likeCount`). Derived from the query cache, so
  // the header pill and the info sheet can never disagree.
  const isSubscribed = feed?.isLiked ?? false;
  const subscriberCount = feed?.likeCount ?? 0;

  const pinKey = `custom:${feedId}`;
  const isPinned = isFeedPinned(pinKey);
  const isOwner = Boolean(feed?.ownerOxyUserId && user?.id && feed.ownerOxyUserId === user.id);

  const TABS = useMemo(
    () => TABS_CONFIG.map((tab) => ({ id: tab.id, label: t(tab.labelKey) })),
    [t],
  );

  const infoDialog = useDialogControl();
  const { open: openInfoSheet, close: closeInfoSheet } = infoDialog;

  const onTogglePin = useCallback(() => {
    if (isFeedPinned(pinKey)) unpin(pinKey);
    else pin({ key: pinKey, descriptor: `custom|${feedId}` });
  }, [feedId, pinKey, isFeedPinned, pin, unpin]);

  const onEdit = useCallback(() => {
    router.push(`/feeds/${feedId}/edit`);
  }, [feedId, router]);

  /**
   * Subscribe / unsubscribe. `POST|DELETE /feeds/:id/like` is the ONE
   * custom-feed subscription endpoint — it writes the `FeedLike` row and moves
   * `CustomFeed.subscriberCount`, which is what the marketplace, the saved-feeds
   * list and this screen all read back.
   */
  const subscription = useMutation({
    mutationFn: (nextSubscribed: boolean) =>
      nextSubscribed ? customFeedsService.likeFeed(feedId) : customFeedsService.unlikeFeed(feedId),
    onMutate: async (nextSubscribed) => {
      await queryClient.cancelQueries({ queryKey: feedQueryKey });
      const previous = queryClient.getQueryData<CustomFeedDetail>(feedQueryKey);
      queryClient.setQueryData<CustomFeedDetail>(feedQueryKey, (current) =>
        current
          ? {
              ...current,
              isLiked: nextSubscribed,
              likeCount: Math.max(0, (current.likeCount ?? 0) + (nextSubscribed ? 1 : -1)),
            }
          : current,
      );
      return { previous };
    },
    onSuccess: (result) => {
      // The server is authoritative — it also settles the idempotent cases
      // (subscribing to a feed the viewer already subscribed to).
      queryClient.setQueryData<CustomFeedDetail>(feedQueryKey, (current) =>
        current ? { ...current, isLiked: result.liked, likeCount: result.likeCount } : current,
      );
    },
    onError: (error, _nextSubscribed, context) => {
      if (context?.previous) {
        queryClient.setQueryData(feedQueryKey, context.previous);
      }
      logger.warn('Failed to update feed subscription', { error, feedId });
      toast(t('feeds.subscribeError'), { type: 'error' });
    },
  });

  const { mutate: mutateSubscription, isPending: isSubscribing } = subscription;

  const onToggleSubscribe = useCallback(() => {
    if (isSubscribing) return;
    mutateSubscription(!isSubscribed);
  }, [isSubscribing, isSubscribed, mutateSubscription]);

  const onShare = useCallback(async () => {
    if (!feed) return;
    const url = `${WEB_BASE_URL}/feeds/${feedId}`;
    await shareLink({
      title: `${feed.title} on Mention`,
      message: `Check out "${feed.title}" on Mention!`,
      url,
      copiedToast: t('widgetMenu.linkCopied'),
      errorToast: t('widgetMenu.shareFailed'),
    });
  }, [feed, feedId, t]);

  const handleTabPress = useCallback((tabId: string) => {
    setActiveTab(tabId as FeedTab);
  }, []);

  const members: FeedProfile[] = feed?.members ?? [];
  const keywords: string[] = feed?.keywords ?? [];

  const tabBar = useMemo(
    () => (
      toElement(LTabs([activeTab, handleTabPress], TABS.map((tab: { id: string; label: string; count?: number }) => TabItem(tab.id, tab.label).count(tab.count))).style('underline'))
    ),
    [TABS, activeTab, handleTabPress, feedId],
  );

  const listHeader = useMemo(() => {
    if (!feed) return null;
    return toElement(VStack(Embed(tabBar)));
  }, [feed, tabBar]);

  // A missing route param can never resolve to a feed — surface it as the same
  // failure the user would get from a dead feed id rather than spinning forever.
  const hasError = feedQuery.isError || feedId.length === 0;
  const isLoading = feedQuery.isPending && !hasError;

  return Group(Embed(hasError ? (
    toElement(VStack(Embed(<EmptyState
      illustration={feedId ? 'unavailable' : 'notFound'}
      title={t('feeds.loadError')}
      action={
        feedId
          ? { label: t('common.retry'), onPress: () => void feedQuery.refetch() }
          : undefined
      }
    />)).flex('1').align('center').justify('center'))
  ) : isLoading ? (
    <DetailSkeleton />
  ) : activeTab === 'recent' ? (
    // `recent` is the ONLY feed tab and it is the virtualized, scroll-owning
    // Feed (NOT scrollEnabled={false}) — it owns the document scroll on web
    // (window virtualizer) with the tab bar passed as its listHeaderComponent.
    // It renders the stored definition through the engine timeline (the same
    // `/feeds/:id/timeline` the home custom tabs use), so definition-based
    // feeds render here too. The other tabs (profiles/topics/reviews) render
    // NON-feed content in the screen's own scroller.
    (<Feed type="custom" filters={{ customFeedId: feedId }} listHeaderComponent={listHeader} />)
  ) : (
    toElement(ScrollView(Embed(tabBar), Embed(activeTab === 'profiles' && <ProfilesTab members={members} />), Embed(activeTab === 'topics' && <TopicsTab keywords={keywords} />), Embed(activeTab === 'reviews' && <ReviewsTab feedId={feedId} />)).stickyIndices([0]))
  )), /* Feed info */ Embed(feed && (
    toElement(LDialog(Embed(<FeedInfoContent
      feed={feed}
      subscriberCount={subscriberCount}
      isSubscribed={isSubscribed}
      isSubscribing={isSubscribing}
      isPinned={isPinned}
      isOwner={isOwner}
      onToggleSubscribe={onToggleSubscribe}
      onTogglePin={onTogglePin}
      onEdit={onEdit}
      onShare={onShare}
      onClose={closeInfoSheet}
    />)).label(feed.title).presentAt('bottom', { md: 'center' }).padding('none').control(infoDialog))
  ))).screenScroll('auto').header(feed ? Embed((<FeedHeaderBar
    feed={feed}
    subscriberCount={subscriberCount}
    isSubscribed={isSubscribed}
    isSubscribing={isSubscribing}
    onToggleSubscribe={onToggleSubscribe}
    isPinned={isPinned}
    onTogglePin={onTogglePin}
    onOpenInfo={openInfoSheet}
  />)) : Header('Feed').onBack(back).backLabel(t('common.back', { defaultValue: 'Back' })).inPage());
});

const headerStyles = StyleSheet.create({
  pressHighlight: {
    ...StyleSheet.absoluteFill,
    borderRadius: 8,
    opacity: 0,
  },
});

const styles = StyleSheet.create({
  topicRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  }
});

const reviewStyles = StyleSheet.create({
  reviewCard: {
    paddingVertical: 16,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});

export default function AvailableCustomFeedTimelineScreen() {
  return (
    <SupervisedFeatureGate>
      <CustomFeedTimelineScreen />
    </SupervisedFeatureGate>
  );
}
