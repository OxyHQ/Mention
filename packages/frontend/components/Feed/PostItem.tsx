import { MAX_POST_DOCUMENTS } from '@mention/shared-types/post';
import { extractUrls } from '@/utils/extractUrls';
import { ownProfileLinkHandle } from '@/utils/ownProfileLinks';
import React, { useCallback, useMemo, useState, lazy, Suspense, Fragment } from 'react';
import { StyleSheet, View, Pressable, Text, type GestureResponderEvent } from 'react-native';
import { Link, useRouter, type Href } from '@/lib/navigation/router';
import type {
  PostUser,
  PostAttachmentDescriptor,
  PostAttachmentBundle,
  PostContent,
  PostEngagementSummary,
  ClarityDocument,
  PostRoomContent,
} from '@mention/shared-types/post';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { toReaderText } from '@mention/shared-types/textEntities';
import type { FeedPostSlice } from '@mention/shared-types/feed';
import { RiHeartFill } from '@oxy.so/bloom/icons/RiHeartFill';
import { usePostSelector } from '../../stores/postsStore';
import PostHeader from '../Post/PostHeader';
import { HEADER_CONTENT_GAP, POST_CONTEXT_ROW_HEIGHT } from '../Post/postContextRowLayout';
import { ProfileHoverCard } from '../ProfileHoverCard';
import PostContentText from '../Post/PostContentText';
import PostLaneChip from '../Post/PostLaneChip';
import { PostCrosspostRow } from '../Post/PostCrosspostRow.bloom';
import PostCommunityRow from '../Post/PostCommunityRow';
import { ContentWarning } from '../Post/ContentWarning.bloom';
import { postContentWarning } from '@/utils/postWarning';
import { CommunityNoteCard } from '@/components/CommunityNotes/CommunityNoteCard.bloom';
import { PostCorrectionNotice } from '../Post/PostCorrectionNotice.bloom';
import PostActions from '../Post/PostActions';
import { BoostAction } from '../Post/Boost/BoostAction';
import type { PromotionPost } from '@/types/boost';
import PostDetailStats from '../Post/PostDetailStats';
import { PostLocation } from '../Post/PostLocation.bloom';
import PostAttachmentsRow from '../Post/PostAttachmentsRow';
import type { NestedPostRenderer } from '../Post/Attachments/PostAttachmentNested';
import { RiCornerDownRightLine } from '@oxy.so/bloom/icons/RiCornerDownRightLine';
import { Text as BloomText } from '@oxy.so/bloom/typography';
import { useTranslation } from 'react-i18next';
import { usePostInteractions } from './postInteractions';
import { noteProfileVisitOrigin } from '@/lib/trafficReporter';
import { showRepostMenu } from './showRepostMenu.bloom';
import { RiPushpinLine } from '@oxy.so/bloom/icons/RiPushpinLine';
import { RiRepeat2Line } from '@oxy.so/bloom/icons/RiRepeat2Line';
import { useColorTokens } from '@oxy.so/bloom/theme';
import { usePostLanguage } from '@/hooks/usePostLanguage';
import { usePostLanguagePicker } from '@/hooks/usePostLanguagePicker';
import { presentSheet } from '@/utils/sheet';
import { openPostInsights, type OpenPostPanel } from '@/components/Post/postEngagementContext';
import { postLinkCards, quotedLinkUrls } from '@/utils/postLinkCards';
import {
  THREAD_LINE_WIDTH,
  THREAD_LINE_BORDER_RADIUS,
  THREAD_LINE_Z_INDEX,
} from '@/components/Compose/composeLayout';
import { POST_ITEM_SPACING, POST_AVATAR_SIZE, REPLY_BRANCH_INDENT } from '@/styles/shared';
import { SubtleHover } from '@oxy.so/bloom/subtle-hover';
import { enterThreadHover, leaveThreadHover } from '@/stores/threadHoverStore';
import { patchPostReader, usePostReader } from '@/stores/readerStateStore';
import { ThreadHoverOverlay } from './ThreadHoverOverlay.bloom';
import { mergeKnownIdentity, useKnownIdentitySet } from '@/stores/identityUpdates';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { reportFeedInteraction } from '@/utils/feedTelemetry';
import { formatFullTimestamp } from '@/utils/dateUtils';
import { displayNameOrHandle } from '@/utils/displayName';
import {
  isPrivateMention,
  postAcceptsReplies,
  reportableReplyPermission,
} from '@/utils/postReplies';
import { resolveReplyContextRow } from '@/utils/replyContextRow';
import { openExternalLink } from '@/utils/openExternalLink';
import { toElement } from '@oxy.so/bloom-language/core';

// Lazy load modals/sheets only when the user opens them.
// The menu's rows pull in the whole action service graph (mute, report, lanes,
// lists…), and a reader opens the menu of almost no row: load it on first open.
const PostMenuContent = lazy(() =>
  import('./PostMenuContent').then((m) => ({ default: m.PostMenuContent })),
);
const PostArticleModal = lazy(() => import('@/components/Post/PostArticleModal'));
const EngagementList = lazy(() =>
  import('@/components/Post/EngagementList.bloom').then((m) => ({
    default: (
      props: Parameters<typeof m.EngagementList> extends []
        ? Record<string, never>
        : NonNullable<Parameters<typeof m.EngagementList>[number]>,
    ) =>
      toElement(
        (m.EngagementList as (...args: unknown[]) => ReturnType<typeof m.EngagementList>)(props),
      ),
  })),
);
const CollaboratorsList = lazy(() =>
  import('@/components/Post/CollaboratorsList.bloom').then((m) => ({
    default: (
      props: Parameters<typeof m.CollaboratorsList> extends []
        ? Record<string, never>
        : NonNullable<Parameters<typeof m.CollaboratorsList>[number]>,
    ) =>
      toElement(
        (m.CollaboratorsList as (...args: unknown[]) => ReturnType<typeof m.CollaboratorsList>)(
          props,
        ),
      ),
  })),
);

// The row's `.bloom` leaves, drawn as JSX: a plain `toElement(X({ … }))` call in the
// row's render reads, to the React Compiler, as a function that may mutate what it is
// handed, and the compiler would then skip PostItemContent. JSX props are frozen.
const PostCrosspostRowView = (props: Parameters<typeof PostCrosspostRow>[0]) =>
  toElement(PostCrosspostRow(props));
const PostLocationView = (props: Parameters<typeof PostLocation>[0]) =>
  toElement(PostLocation(props));
const ThreadHoverOverlayView = (props: Parameters<typeof ThreadHoverOverlay>[0]) =>
  toElement(ThreadHoverOverlay(props));

/** Stable identity for the "no link previews" case (see `documents` below). */
const EMPTY_LINK_PREVIEWS: ClarityDocument[] = [];

/** Stable identity for a post whose content failed to hydrate (see `content` below). */
const EMPTY_CONTENT: PostContent = {};

/** Vertical inset of the nested (quote) card — see `styles.nestedPostContainer`. */
const NESTED_CARD_PADDING = 12;

// The row's `.bloom` children, drawn as JSX. A plain call in the row's render
// (`toElement(View({ … }))`) is, to the React Compiler, a function that may mutate
// what it is handed, so the post's metadata could change after the row memoized it:
// the compiler then skips PostItemContent entirely and every row runs its ~36
// hand-written hooks (rowCost's hooksPerRow). JSX props are frozen, so it compiles.
const ContentWarningView = (props: Parameters<typeof ContentWarning>[0]) =>
  toElement(ContentWarning(props));
const PostCorrectionNoticeView = (props: Parameters<typeof PostCorrectionNotice>[0]) =>
  toElement(PostCorrectionNotice(props));

interface PostItemProps {
  post: PromotionPost;
  isNested?: boolean;
  showPinned?: boolean;
  style?: object;
  onReply?: () => void;
  nestingDepth?: number;
  isThreadParent?: boolean;
  isThreadChild?: boolean;
  isThreadLastChild?: boolean;
  /** Incoming elbow from the parent of a nested reply. */
  replyBranch?: boolean;
  /**
   * When something is rendered flush below this post (e.g. a "Show this thread"
   * link), drop the container's bottom border + padding so the post connects to
   * it as one block. The element below then owns the single bottom separator.
   */
  attachedBelow?: boolean;
  /**
   * When this row is a PURE repost (boost) surfaced into a feed, the actor who
   * reposted it. The main post body is the ORIGINAL post (passed as `post`);
   * this renders a muted, tappable "Reposted by {displayName}" context row in
   * the avatar-gutter lane ABOVE the header — and above the Pinned/reply-context
   * rows (repost is the outermost reason). Because the original carries no
   * `boost`, the inline header boost glyph stays off, so this is the single
   * repost affordance (no duplicate indicator). Quote posts use `quotedPost`
   * nesting instead and never set this prop.
   */
  repostedBy?: PostUser;
  /**
   * Where `repostedBy` is drawn when a boosted reply is shown under its parent:
   * `headOnly` on the parent heading the slice (the "Reposted by" line, without
   * pairing the reposter's avatar with an author they are not), `shownAbove` on
   * the boosted reply (the avatar pairing, without repeating the line).
   */
  repostPlacement?: 'headOnly' | 'shownAbove';
  socialContext?: FeedPostSlice['socialContext'];
  /**
   * Render the FOCUSED post-detail variant: full-width body, the usual action bar,
   * the full absolute timestamp + engagement-stats rows, and a
   * non-tappable container. Passed ONLY by the post-detail screen for the focused
   * post — NOT by the replies list (replies stay in the compact feed variant). The
   * same `PostItem` renders feed AND detail; only this flag changes.
   */
  isPostDetail?: boolean;
  /** Position in the complete, loaded author thread; never the replies list. */
  threadPosition?: { index: number; total: number };
  /**
   * When this item is rendered inside a feed, the feed's descriptor. Opening
   * the post detail from the feed reports a `click` interaction attributed to
   * this feed. Absent for non-feed renders (post detail, nested previews).
   */
  feedDescriptor?: string;
  /**
   * Thread "unit" wiring (feed rows only). All rows of one thread share the
   * same `sliceKey`; `isThread` is true when this row is part of a multi-post
   * thread, and `threadOpenId` is the thread's root post id. Together they make
   * the whole thread behave as one unit: hovering any post highlights every
   * post of the thread (via the shared `threadHoverStore`), and tapping any
   * post opens the thread at `threadOpenId`. Absent/false for standalone posts.
   */
  sliceKey?: string;
  threadOpenId?: string;
  isThread?: boolean;
  /**
   * Notified right before a tap opens the post detail. A pure observer — it does
   * NOT replace the navigation (use it to record that the row was opened, e.g.
   * the search screen committing its query to the search history).
   */
  onOpen?: () => void;
  /** Feed-level dispatch, read once per feed instead of once per mounted row. */
  openPostEngagement?: OpenPostPanel | null;
}

const PostItemContent: React.FC<PostItemProps> = ({
  post,
  isNested = false,
  showPinned = false,
  style,
  onReply,
  nestingDepth = 0,
  isThreadParent = false,
  isThreadChild = false,
  isThreadLastChild = false,
  replyBranch = false,
  attachedBelow = false,
  repostedBy,
  repostPlacement,
  socialContext,
  isPostDetail: isPostDetailProp = false,
  threadPosition,
  feedDescriptor,
  sliceKey,
  threadOpenId,
  isThread = false,
  onOpen,
  openPostEngagement = null,
}) => {
  const { t } = useTranslation();
  const router = useRouter();
  // The context rows' leading glyphs are drawn in the muted text colour.
  const contextIconColor = useColorTokens().mutedForeground;
  // Every command this row can issue — engagement, share, the ⋯ menu, sources,
  // insights, community notes — from ONE app-lifetime controller. Nothing is
  // instantiated per row; each command resolves the post when pressed.
  const interactions = usePostInteractions();
  const postId = post?.id;
  // The article modal is held as "the post it is open FOR", not as a bare
  // boolean: FlashList reuses this component instance for a different post
  // when a cell is recycled, and a modal open for one post must not show up
  // open on whichever post took over the cell.
  const [articleModalFor, setArticleModalFor] = useState<string | undefined>(undefined);
  const isArticleModalVisible = articleModalFor !== undefined && articleModalFor === postId;
  // The reader's answer to this post's content warning belongs to the POST, not
  // to the row (`readerStateStore`): an opened warning stays open when the
  // reader scrolls away and back, and never opens another post's.
  const isContentWarningOpen = usePostReader(postId, (entry) => entry.contentWarningOpen === true);
  const toggleContentWarning = useCallback(() => {
    patchPostReader(postId, (entry) => ({
      ...entry,
      contentWarningOpen: !entry.contentWarningOpen,
    }));
  }, [postId]);
  // Reactive read of the cached post (compiler-safe `useSyncExternalStore`
  // under the hood — never `useMemo` over an out-of-band SQLite read).
  const storePost = usePostSelector(postId ? String(postId) : undefined);
  const viewPost = storePost ?? post;
  const viewPostId = viewPost?.id ? String(viewPost.id) : undefined;

  // Every actor on this row, corrected against any profile edit made in this
  // session.
  //
  // Each of them is a SNAPSHOT of an identity taken when the server hydrated
  // the post, and nothing rewrites those: the feed query's cached pages and
  // the SQLite copy both keep them, and a remount warm-starts from those pages
  // rather than refetching page 1. So a picture changed after a post was
  // fetched stays wrong on that row until something throws the whole cache
  // away — which is why a full reload looked like the only fix.
  // `stores/identityUpdates` is the one authority that knows better, and
  // resolving it HERE covers every post surface at once: a feed row, a post
  // detail, a quote card and a boosted original are all this same component.
  //
  // All THREE actors, not just the author. They sit side by side in one row —
  // `boostedBy` puts the reposter's picture in the same avatar cluster as the
  // author's — so correcting one and not the others is more conspicuous than
  // correcting none: the same person would be drawn twice, differently, in one
  // cluster. Subscribed by id, so an edit to someone else never wakes this row.
  const knownIdentities = useKnownIdentitySet([
    viewPost?.user?.id,
    repostedBy?.id,
    ...(socialContext?.actors.map((actor) => actor.id) ?? []),
    ...(viewPost?.authors?.map((entry) => entry.id) ?? []),
  ]);
  // Read into locals first: the React Compiler memoizes on the values a memo
  // actually reads, and `viewPost?.user` inside the callback reads as
  // `viewPost` — a mismatch with these deps that made it skip this whole
  // component, the hottest one in the app (#1103).
  const viewUser = viewPost?.user;
  const viewAuthors = viewPost?.authors;
  const author = useMemo(
    () => (viewUser ? mergeKnownIdentity(viewUser, knownIdentities.get(viewUser.id)) : undefined),
    [viewUser, knownIdentities],
  );
  const reposter = useMemo(
    () =>
      repostedBy ? mergeKnownIdentity(repostedBy, knownIdentities.get(repostedBy.id)) : undefined,
    [repostedBy, knownIdentities],
  );
  // The collaborative byline: owner plus each accepted collaborator, drawn as
  // the avatar cluster that replaces the solo avatar.
  const bylineAuthors = useMemo(
    () => viewAuthors?.map((entry) => mergeKnownIdentity(entry, knownIdentities.get(entry.id))),
    [viewAuthors, knownIdentities],
  );

  const viewerState = viewPost?.viewerState ?? {
    isOwner: false,
    isCollaborator: false,
    isLiked: false,
    isDownvoted: false,
    isReposted: false,
    isSaved: false,
  };

  const metadata = viewPost?.metadata ?? {};
  const content: PostContent = viewPost?.content ?? EMPTY_CONTENT;
  const attachmentsBundle: PostAttachmentBundle = viewPost?.attachments ?? {};
  // Module-level EMPTY fallback: a fresh `[]` each render would give the
  // memoized PostAttachmentsRow a new array identity every time and defeat its
  // React.memo (and that of the row's children).
  const documents: ClarityDocument[] = viewPost?.documents ?? EMPTY_LINK_PREVIEWS;
  const quotedUrls = viewPost?.quotedPostUrls;
  const isSensitiveContent = metadata.isSensitive === true;
  // Content warning (federated `summary` / Mastodon CW) surfaced by the backend as
  // `metadata.spoilerText`. Rendered as a visible label above the body — media blur
  // is handled separately via `isSensitiveContent`; this never gates the body text.
  const spoilerText = postContentWarning(viewPost);
  // A content warning GATES the post: while closed, the body and every block
  // below the header (media, links, location, sources, the quoted post) stay
  // hidden behind the warning. Opening it is the reader's consent, so the
  // per-item sensitive-media blur does not ask a second time.
  const isContentGated = spoilerText.length > 0 && !isContentWarningOpen;
  // The post's public correction trail. Absent — not zeroed — on a post that
  // has never been corrected, so presence IS the whole condition for the
  // marker. In practice only a channel post carries one: a personal post keeps
  // its 30-minute edit window and leaves no trail.
  const corrections = metadata.corrections;

  const isOwner = viewerState.isOwner ?? false;
  const isLiked = viewerState.isLiked ?? false;
  const isDownvoted = viewerState.isDownvoted ?? false;
  const isReposted = viewerState.isReposted ?? false;
  const isSaved = viewerState.isSaved ?? false;

  const articleContent = attachmentsBundle.article ?? null;
  const hasArticle = Boolean(articleContent);

  const eventContent = attachmentsBundle.event ?? content.event ?? null;
  const roomContent: PostRoomContent | null = attachmentsBundle.room ?? content.room ?? null;

  const homiioCase = attachmentsBundle.homiioCase ?? content.homiioCase ?? null;
  const vibbrEvent = attachmentsBundle.vibbrEvent ?? content.vibbrEvent ?? null;
  const podcastContent = attachmentsBundle.podcast ?? content.podcast ?? null;

  const jobContent = attachmentsBundle.job ?? content.job ?? null;

  const pollData = attachmentsBundle.poll ?? content.poll ?? null;
  const pollId = content.pollId ?? null;

  const location = attachmentsBundle.location ?? content.location ?? null;
  const hasValidLocation = Boolean(location?.coordinates && location.coordinates.length >= 2);

  // Stable identity for the media array so the memoized PostAttachmentsRow can
  // skip re-rendering on an unrelated like/save/translate. A bare `?? []` would
  // hand it a fresh array each render and defeat its React.memo. Always an array.
  const mediaItems = useMemo(() => {
    const m = attachmentsBundle.media ?? content.media;
    return Array.isArray(m) ? m : [];
  }, [attachmentsBundle.media, content.media]);

  const nestedPost = useMemo(() => {
    if (!viewPost) return null;
    if (viewPost.repost?.originalPost) return viewPost.repost.originalPost;
    if (viewPost.quotedPost) return viewPost.quotedPost;
    if (viewPost.originalPost) return viewPost.originalPost;
    return null;
  }, [viewPost]);

  // A boost whose original is genuinely gone (deleted/never-imported): the
  // backend marks `boost.unavailable` with a null `originalPost`. A boost has an
  // empty body, so we render a muted "no longer available" placeholder in the
  // embedded-original slot instead of a blank card.
  const repostUnavailable = Boolean(viewPost?.repost?.unavailable);
  const quoteUnavailable = Boolean(viewPost?.quotedPostUnavailable) && !nestedPost;

  const hasSourceLinkCard = extractUrls(content.text ?? '')
    .slice(0, MAX_POST_DOCUMENTS)
    .some((url) => ownProfileLinkHandle(url) === undefined);
  const shouldRenderMediaBlock =
    mediaItems.length > 0 ||
    Boolean(nestedPost) ||
    Boolean(pollData) ||
    Boolean(articleContent) ||
    Boolean(eventContent) ||
    Boolean(roomContent) ||
    Boolean(homiioCase) ||
    Boolean(vibbrEvent) ||
    Boolean(podcastContent) ||
    Boolean(jobContent) ||
    documents.length > 0 ||
    hasSourceLinkCard ||
    hasValidLocation;

  const attachmentDescriptors: PostAttachmentDescriptor[] | undefined = Array.isArray(
    content.attachments,
  )
    ? content.attachments
    : undefined;

  // Avatar source resolution is delegated to Bloom's Avatar (via the
  // app-wide ImageResolver). The backend emits the canonical Oxy `User`
  // shape: `avatar` is EITHER a bare Oxy file id OR an absolute URL — for
  // BOTH local and federated actors alike (both are mirrored into the same
  // Oxy storage, so there's no federation-based distinction to make here).
  // We always pass `variant={MEDIA_VARIANT_AVATAR}` unconditionally: Bloom's
  // Avatar ignores `variant` entirely when `source` turns out to be an
  // already-absolute URL (rendered straight through) and only applies it
  // when resolving a bare Oxy file id, so there's nothing for this
  // component to detect or branch on.
  //
  // A CHANNEL post has no separate signature to paint: a channel is an Oxy
  // account, so it IS the author and its avatar arrives in `user.avatar` like
  // anybody else's.
  const avatarSource = author?.avatar;
  const avatarVariant = MEDIA_VARIANT_AVATAR;

  // No separate avatar prefetch: the row's own <Avatar> requests the same image
  // in the same commit, so a prefetch only added a request and a hook per row.

  // `isDetailMain` = the FOCUSED post itself (detail variant). Only that post is
  // not a link, because it is a link to the page it is already on — every other
  // row on a `/p/` screen (a reply, an ancestor, a thread continuation) IS a link
  // to its own thread. Derived from props alone, deliberately: reading the route
  // here would re-render every mounted row on every navigation, and flipping the
  // row's element type mid-navigation would remount the whole visible feed.
  const isDetailMain = isPostDetailProp && !isNested;
  const isTappable = isNested || !isDetailMain;

  // A thread (multi-post slice) behaves as one unit: every row shares one
  // `sliceKey`, hovering any row highlights them all, and tapping any row opens
  // the thread at its `threadOpenId`. Standalone posts have no slice wiring and
  // keep per-post hover + their own detail target.
  const isThreadUnit = Boolean(isThread && sliceKey);
  // A post can appear in more than one pane. Ownership must be per instance so
  // a late hover-out or unmount cannot clear another pane's active gesture.
  const [hoverOwner] = useState(() => ({}));

  // Where opening this row goes: thread posts open the whole thread at its
  // subject (`threadOpenId`); standalone posts open their own detail. The tap and the time label's
  // link both read it, so the link a crawler follows is the page a tap opens.
  // `null` when the row opens nothing (the detail view's own main post).
  const openPostHref = useMemo<Href | null>(() => {
    if (!isTappable || !viewPostId) return null;
    return `/p/${isThreadUnit && threadOpenId ? threadOpenId : viewPostId}`;
  }, [isTappable, viewPostId, isThreadUnit, threadOpenId]);

  // What opening the post means besides navigating — shared by the row's tap
  // and the time label's link, which navigates by itself.
  const recordOpen = useCallback(() => {
    // Best-effort feed-ranking signal: opening a post from a feed is a
    // strong positive interaction. No-op when not rendered in a feed
    // (feedDescriptor undefined) or for federated previews without an id.
    if (feedDescriptor && viewPostId) {
      reportFeedInteraction(feedDescriptor, viewPostId, 'click');
    }
    onOpen?.();
  }, [feedDescriptor, viewPostId, onOpen]);

  const goToPost = useCallback(
    (event?: GestureResponderEvent) => {
      // A nested item is its OWN tap target: opening it must NOT also trigger the
      // outer post's press. On React Native Web the press bubbles through the DOM,
      // so stop it here. The outer boost row navigates to the boost's own detail;
      // only the inner card navigates to the embedded original.
      if (isNested) {
        event?.stopPropagation?.();
      }
      if (openPostHref) {
        recordOpen();
        router.push(openPostHref);
      }
    },
    [router, openPostHref, isNested, recordOpen],
  );

  // Canonical profile handle for the author. Built from the full actor so a
  // federated actor resolves to `username@domain` (via isFederated + instance)
  // rather than a bare local-part. Display AND navigation both use this single
  // value so they can never diverge. Empty for a degraded/unresolvable author
  // (empty handle) → no `@handle` shown and no tappable link.
  const authorHandle = useMemo(
    () => (author ? (getNormalizedUserHandle(author) ?? undefined) : undefined),
    [author],
  );

  // The avatar and the identity line both open the author's own profile; the
  // identity line is a `Link` there, the avatar a tap.
  // Opening it starts the profile's pinned post and feed from the id this row
  // already holds, instead of after the profile lookup on the other side.
  const authorHref = useMemo(() => profileHrefForUser(author), [author]);
  const authorId = author?.id;
  const prefetchAuthorProfile = useCallback(() => {
    interactions.prefetchProfile(authorId);
    // Lets the profile's anonymous visit count credit this post (#2371).
    noteProfileVisitOrigin(authorId, viewPostId);
  }, [interactions, authorId, viewPostId]);
  const goToAuthorProfile = useCallback(() => {
    if (authorHref) {
      prefetchAuthorProfile();
      router.push(authorHref);
    }
  }, [router, authorHref, prefetchAuthorProfile]);

  // "Reposted by X" row → the BOOSTER's profile.
  // Canonical handle of the BOOSTER, on the same terms as `authorHandle`: it
  // drives the "Reposted by" row's link and its hover preview from one value.
  const reposterHandle = useMemo(() => getNormalizedUserHandle(reposter) ?? undefined, [reposter]);
  const reposterHref = useMemo(() => profileHrefForUser(reposter), [reposter]);
  // The community a federated post was written in ("in !name@instance").
  const community = viewPost?.community;
  const communityHandle = useMemo(
    () => getNormalizedUserHandle(community) ?? undefined,
    [community],
  );
  const communityHref = useMemo(() => profileHrefForUser(community), [community]);

  // Pass the originating feed descriptor as the engagement `source` so the
  // backend can attribute a like/save/boost to the surface it happened on
  // (e.g. a like in the Videos feed = interest in the video, not the author).
  // Undefined outside a feed (post detail / nested) → normal, unattributed write.
  const handleLike = useCallback(() => {
    if (!viewPost || !interactions.requireSession()) return false;
    void interactions.toggleLike(viewPost, feedDescriptor);
    return true;
  }, [interactions, viewPost, feedDescriptor]);
  const handleDownvote = useCallback(() => {
    if (viewPost) void interactions.toggleDownvote(viewPost);
  }, [interactions, viewPost]);
  const handleSave = useCallback(() => {
    if (viewPost) void interactions.toggleSave(viewPost, feedDescriptor);
  }, [interactions, viewPost, feedDescriptor]);
  const handleRepost = useCallback(() => {
    if (!viewPost || !viewPostId) return;
    if (!interactions.requireSession()) return;
    showRepostMenu({
      isBoosted: isReposted,
      quotesDisabled: Boolean(metadata.quotesDisabled),
      onRepost: () => {
        void interactions.toggleRepost(viewPost, feedDescriptor);
      },
      onQuote: () => {
        if (interactions.requireSession())
          router.push(`/compose?quotePostId=${encodeURIComponent(viewPostId)}`);
      },
    });
  }, [
    interactions,
    viewPost,
    viewPostId,
    feedDescriptor,
    isReposted,
    metadata.quotesDisabled,
    router,
  ]);
  const handleShare = useCallback(() => {
    if (viewPost) interactions.share(viewPost);
  }, [interactions, viewPost]);
  const handleSendInAllo = useCallback(() => {
    if (viewPostId) interactions.sendInAllo(viewPostId);
  }, [interactions, viewPostId]);

  const handleReply = useCallback(() => {
    if (!interactions.requireSession()) return;
    if (onReply) {
      onReply();
      return;
    }
    if (viewPostId) {
      router.push(`/compose?replyToPostId=${viewPostId}`);
    }
  }, [interactions, onReply, router, viewPostId]);

  // Reading this post in another language. The server already resolved ONE body
  // for this viewer, so everything here is the reader deliberately overruling
  // that choice: `displayText` overrides the body, and it is `null` whenever the
  // server's own resolution is what's on screen. There is no standing control
  // for any of it — a multilingual post reads as one post, and the action bar's
  // translate icon is the whole surface.
  const {
    options: languageOptions,
    activeTag: activeLanguageTag,
    displayText: languageDisplayText,
    isTranslating,
    isTranslated,
    canTranslate,
    selectLanguage,
    toggleReaderTranslation,
  } = usePostLanguage(content, viewPostId, metadata.language, isOwner);
  const openLanguagePicker = usePostLanguagePicker(
    languageOptions,
    activeLanguageTag,
    selectLanguage,
  );

  // A federated link post's title opens the link it is about; the rest of the
  // card still opens the post.
  const titleLinkUrl = content.title ? content.linkUrl : undefined;
  const openTitleLink = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      if (titleLinkUrl) void openExternalLink(titleLinkUrl);
    },
    [titleLinkUrl],
  );

  const openArticleSheet = useCallback(() => {
    if (hasArticle) {
      setArticleModalFor(postId);
    }
  }, [hasArticle, postId]);

  const closeArticleSheet = useCallback(() => {
    setArticleModalFor(undefined);
  }, []);

  // Each shell host opens its supporting panel; standalone posts use the shared sheet.
  const handleInsightsPress = useCallback(() => {
    if (viewPostId) openPostInsights(openPostEngagement, viewPostId, interactions.openInsights);
  }, [openPostEngagement, interactions, viewPostId]);
  const openEngagementList = useCallback(
    (type: 'likes' | 'reposts') => {
      if (!viewPostId) return;
      if (openPostEngagement?.(viewPostId, type)) return;
      void presentSheet(
        (surface) => (
          <Suspense fallback={null}>
            <EngagementList postId={viewPostId} type={type} onClose={() => surface.dismiss()} />
          </Suspense>
        ),
        {
          label:
            type === 'likes'
              ? t('post.likesTitle', { defaultValue: 'Likes' })
              : t('post.repostsTitle', { defaultValue: 'Reposts' }),
          // The list owns its scrolling: no second scroll container around it.
          scrollable: false,
        },
      );
    },
    [viewPostId, t, openPostEngagement],
  );

  // Bound once each so the memoized <PostDetailStats> is not handed a fresh
  // closure on every render of the focused post.
  const openLikesList = useCallback(() => openEngagementList('likes'), [openEngagementList]);
  const openRepostsList = useCallback(() => openEngagementList('reposts'), [openEngagementList]);
  // Quotes are posts, not actors, so they get a feed screen instead of the
  // engagement list the other two counters open.
  const openQuotesList = useCallback(() => {
    if (viewPostId) router.push(`/p/${viewPostId}/quotes`);
  }, [router, viewPostId]);

  // Owner + accepted collaborators, already hydrated on the post. A post is
  // collaborative when it carries more than one author.
  const collaborators = viewPost?.authors;
  const isCollab = (collaborators?.length ?? 0) > 1;

  // Open the author list — the byline shows first names only, so this is where
  // the full @usernames live. Content is already on the post (no fetch).
  //
  // A signed CHANNEL post lands here too, and "Collaborators" is wrong for it:
  // nobody co-authored anything, one account published what one person wrote.
  // `writer` is the role hydration gives only that person, so it is what picks
  // the heading.
  const openCollaboratorsList = useCallback(() => {
    if (!collaborators || collaborators.length <= 1) return;
    const namesWriter = collaborators.some((a) => a.role === 'writer');
    const label = namesWriter
      ? t('collab.writtenByTitle', { defaultValue: 'Published by' })
      : t('collab.collaboratorsTitle', { defaultValue: 'Collaborators' });
    void presentSheet(
      (surface) => (
        <Suspense fallback={null}>
          <CollaboratorsList
            authors={collaborators}
            onClose={() => surface.dismiss()}
            title={label}
          />
        </Suspense>
      ),
      { label, scrollable: false },
    );
  }, [collaborators, t]);

  const roomId = roomContent?.roomId;
  const handleRoomPress = useCallback(() => {
    if (!roomId) return;
    router.push({
      pathname: '/live-rooms/live/[id]',
      params: { id: roomId },
    });
  }, [roomId, router]);

  const communityNote = viewPost?.communityNote;
  const openCommunityNoteAbout = useCallback(() => {
    if (communityNote) interactions.openCommunityNoteAbout(communityNote);
  }, [communityNote, interactions]);

  // Memoize the structured props handed to the memoized children so they keep a
  // stable identity across re-renders. The inline object/array literals these
  // replace were rebuilt every render, defeating the React.memo on
  // PostAttachmentsRow (media/video subtree) and PostActions — so a like/save/
  // translate re-rendered the whole attachment subtree unnecessarily.
  const articleProp = useMemo(
    () =>
      articleContent
        ? {
            title: articleContent.title,
            body: articleContent.body ?? articleContent.excerpt,
            articleId: articleContent.articleId,
          }
        : null,
    [articleContent],
  );

  const eventProp = useMemo(
    () =>
      eventContent
        ? {
            eventId: eventContent.eventId,
            name: eventContent.name,
            date: eventContent.date,
            location: eventContent.location,
            description: eventContent.description,
          }
        : null,
    [eventContent],
  );

  const roomProp = useMemo(
    () =>
      roomContent && roomId
        ? {
            roomId,
            title: roomContent.title,
            status: roomContent.status,
            topic: roomContent.topic,
            host: roomContent.host,
          }
        : null,
    [roomContent, roomId],
  );

  // The cards the attachment row draws for this post, so the body drops a
  // trailing link one of them already shows (`postLinkCards` is the row's own rule).
  const linkCards = useMemo(
    () => postLinkCards(content.text, documents, quotedUrls),
    [content.text, documents, quotedUrls],
  );
  const quotedBodyLinks = useMemo(
    () => quotedLinkUrls(documents, quotedUrls ?? []),
    [documents, quotedUrls],
  );

  const engagementSummary: PostEngagementSummary | undefined = viewPost?.engagement;
  const actionsEngagement = useMemo(
    () => ({
      replies: engagementSummary?.replies ?? 0,
      boosts: engagementSummary?.reposts ?? 0,
      likes: engagementSummary?.likes ?? 0,
      downvotes: engagementSummary?.downvotes ?? 0,
      saves: engagementSummary?.saves ?? 0,
      // Undefined on any DTO the detail endpoints did not produce (feed
      // rows, cache seeds) — the stats row simply omits the entry until a
      // detail read fills it in.
      quotes: engagementSummary?.quotes,
      views: engagementSummary?.views ?? null,
    }),
    [
      engagementSummary?.replies,
      engagementSummary?.reposts,
      engagementSummary?.likes,
      engagementSummary?.downvotes,
      engagementSummary?.saves,
      engagementSummary?.quotes,
      engagementSummary?.views,
    ],
  );

  if (!viewPost || !author) {
    return null;
  }

  // Canonical post-item layout tokens (single source of truth: POST_ITEM_SPACING in styles/shared.ts).
  // HPAD/VPAD/SECTION_GAP = 12, AVATAR_SIZE = 40, AVATAR_GAP = 12, AVATAR_OFFSET = 64.
  const { HPAD, VPAD, SECTION_GAP, AVATAR_OFFSET } = POST_ITEM_SPACING;
  const contentLeftOffset = isNested || isDetailMain ? HPAD : AVATAR_OFFSET;

  // Focused content and actions share the full-width inset.
  // The scheduled preview shows the publish time above the card.
  const postDate = metadata.status === 'scheduled' ? undefined : metadata.createdAt;
  const fullTimestamp = isDetailMain ? formatFullTimestamp(postDate ?? '') : '';

  // Keep text posts on the normal section rhythm, but let no-text posts hug
  // their first external content block using the same small gap PostHeader uses
  // between the identity row and inline body text. Subsequent external blocks
  // still use the normal section gap.
  const hasBelowHeaderBlocks = Boolean(
    (hasValidLocation && location) ||
      shouldRenderMediaBlock ||
      repostUnavailable ||
      quoteUnavailable ||
      !isNested,
  );
  const headerToBlocksGap = content.text || content.title ? SECTION_GAP : HEADER_CONTENT_GAP;

  // Read off the POST, never passed in — see `resolveReplyContextRow` for the
  // rule and why it lives there rather than in each caller.
  const replyContextRow = resolveReplyContextRow({
    post: viewPost,
    isNested,
    parentShownAbove: isThreadChild,
  });

  const postAuthor = displayNameOrHandle(
    author.name?.displayName,
    authorHandle ? `@${authorHandle}` : '',
  );
  const summaryText = content.title ?? toReaderText(content.text ?? '');
  const postTextSummary = summaryText
    ? summaryText.length > 80
      ? `${summaryText.substring(0, 80)}...`
      : summaryText
    : '';
  const postAccessibilityLabel = postTextSummary
    ? `${postAuthor}: ${postTextSummary}`
    : `Post by ${postAuthor}`;

  // The lane chip, in the identity line right after the time.
  //
  // The lane rides on `viewPost.lane` — the DTO — and is deliberately NOT a
  // prop on this component. `PostItem`'s `React.memo` comparator enumerates
  // every prop, so lane data arriving as one and missed there would leave a
  // recycled FlashList row showing the PREVIOUS row's lane; reading it off the
  // post makes that class of bug unreachable. (The comparator still compares
  // `lane.id` explicitly, so the row re-renders when the lane changes without
  // relying on `metadata.updatedAt` moving with it.)
  //
  // Suppressed on the two header shapes whose identity line is already saying
  // something more important about who published the post: a boost (the line
  // belongs to the reposter's reason) and a collaborative byline (the line is
  // already a list of authors). The third suppression — a row inside the lane's
  // own tab — lives in the chip, which is where the feed descriptor is known.
  // A lane belongs to its publisher, and the publisher is the post's author —
  // a channel account included — so the chip always links to the author's own
  // lane tab.
  const laneSlot =
    viewPost.lane && !viewPost.repost && !isCollab ? (
      <PostLaneChip
        lane={viewPost.lane}
        authorHandle={authorHandle || ''}
        feedDescriptor={feedDescriptor}
      />
    ) : null;

  // Thread line positioning: center on avatar, use shared style constants from composeLayout
  const THREAD_LINE_LEFT = HPAD + POST_AVATAR_SIZE / 2 - THREAD_LINE_WIDTH / 2;
  const THREAD_LINE_W = THREAD_LINE_WIDTH;

  // Bluesky-style context rows (Reposted by / Pinned / Replying to), rendered as
  // the first children of PostHeader's content column so the text aligns with the
  // display name (no more pl-[60px] — same column as the name). Each row is a
  // consistent POST_CONTEXT_ROW_HEIGHT tall; the avatar stays top-aligned (the
  // column grows down). The icon keeps `-ml-4` to poke left into the avatar
  // gutter; repost is the outermost reason, then pinned, then reply.
  const contextRows: React.ReactNode[] = [];
  if (reposter && repostPlacement !== 'shownAbove') {
    const repostedBy = (
      <Text className="text-muted-foreground text-[13px] font-semibold" numberOfLines={1}>
        {t('post.repostedBy', { defaultValue: 'Reposted by' })}{' '}
        {displayNameOrHandle(
          reposter.name?.displayName,
          reposterHandle ? `@${reposterHandle}` : '',
        )}
      </Text>
    );
    contextRows.push(
      <ProfileHoverCard key="reposted" username={reposterHandle}>
        <View className="flex-row items-center" style={{ height: POST_CONTEXT_ROW_HEIGHT }}>
          <View style={styles.contextRowIcon}>
            <RiRepeat2Line width={13} height={13} fill={contextIconColor} />
          </View>
          {reposterHref ? (
            // A link to the BOOSTER's profile. The click stops here:
            // the row beneath it opens the ORIGINAL post, and must
            // not navigate a second time.
            <Link href={reposterHref} push asChild onPress={(event) => event.stopPropagation()}>
              {repostedBy}
            </Link>
          ) : (
            repostedBy
          )}
        </View>
      </ProfileHoverCard>,
    );
  }
  if (
    !isNested &&
    socialContext &&
    socialContext.postId === viewPostId &&
    socialContext.total > 0 &&
    !(
      socialContext.type === 'boostedBy' &&
      reposter &&
      socialContext.actors.every((actor) => actor.id === reposter.id)
    )
  ) {
    const names = socialContext.actors
      .slice(0, 2)
      .map((actor) => {
        const identity = mergeKnownIdentity(actor, knownIdentities.get(actor.id));
        return displayNameOrHandle(
          identity.name?.displayName,
          getNormalizedUserHandle(identity) ?? '',
        );
      })
      .filter(Boolean);
    const isRepostSocialContext = socialContext.type === 'boostedBy';
    const label = isRepostSocialContext
      ? `${t('post.repostedBy', { defaultValue: 'Reposted by' })} ${names.join(', ')}`
      : names.length < 2 || socialContext.total === 1
        ? t('post.likedBy.one', { name1: names[0], defaultValue: 'Liked by {{name1}}' })
        : socialContext.total === 2
          ? t('post.likedBy.two', {
              name1: names[0],
              name2: names[1],
              defaultValue: 'Liked by {{name1}} and {{name2}}',
            })
          : t('post.likedBy.many', {
              name1: names[0],
              name2: names[1],
              count: socialContext.total - 2,
              defaultValue: 'Liked by {{name1}}, {{name2}} and {{count}} others',
            });
    if (names.length > 0)
      contextRows.push(
        <Pressable
          key="social-reason"
          className="flex-row items-center"
          style={{ height: POST_CONTEXT_ROW_HEIGHT }}
          accessibilityRole="button"
          accessibilityLabel={label}
          onPress={(event) => {
            event.stopPropagation();
            if (isRepostSocialContext) openRepostsList();
            else openLikesList();
          }}
        >
          <View style={styles.contextRowIcon}>
            {isRepostSocialContext ? (
              <RiRepeat2Line width={13} height={13} fill={contextIconColor} />
            ) : (
              <RiHeartFill width={13} height={13} fill={contextIconColor} />
            )}
          </View>
          <Text
            className="text-muted-foreground text-[13px] font-semibold shrink"
            numberOfLines={1}
          >
            {label}
          </Text>
        </Pressable>,
      );
  }
  if (showPinned) {
    contextRows.push(
      <View
        key="pinned"
        className="flex-row items-center"
        style={{ height: POST_CONTEXT_ROW_HEIGHT }}
      >
        <View style={styles.contextRowIcon}>
          <RiPushpinLine width={13} height={13} fill={contextIconColor} />
        </View>
        <Text className="text-muted-foreground text-[13px] font-semibold" numberOfLines={1}>
          {t('post.pinned', { defaultValue: 'Pinned' })}
        </Text>
      </View>,
    );
  }
  // `Instagram · Threads` — one piece of writing published to two networks,
  // rendered once. The provenance rides on `viewPost.crosspost` (the DTO) for
  // the same reason the lane does: a FlashList row that is recycled must not be
  // able to keep the previous row's provenance, and reading it off the post
  // makes that unreachable.
  //
  // Last of the context rows on purpose. "Reposted by", "Pinned" and "Replying
  // to" all say something about how this post came to be in front of the
  // reader; this says something about the post itself, and the ordering keeps
  // the more urgent context nearest the name.
  // Where a federated post was written — "in !technology@lemmy.world". A reply
  // belongs to its thread's community, so only a post that starts one says it.
  if (communityHandle && !viewPost.replyContext) {
    contextRows.push(
      <PostCommunityRow key="community" handle={communityHandle} href={communityHref} />,
    );
  }
  if (viewPost.crosspost) {
    contextRows.push(<PostCrosspostRowView key="crosspost" crosspost={viewPost.crosspost} />);
  }
  if (replyContextRow) {
    // Named when the parent author resolved; otherwise the row still states
    // that this is a reply — the alternative (rendering nothing) is what made
    // a context-free reply read as an ordinary top-level post.
    const replyRow = (
      <View className="flex-row items-center" style={{ height: POST_CONTEXT_ROW_HEIGHT }}>
        <View style={styles.contextRowIcon}>
          <RiCornerDownRightLine width={13} height={13} fill={contextIconColor} />
        </View>
        <Text className="text-muted-foreground text-[13px] font-semibold" numberOfLines={1}>
          {replyContextRow.label
            ? `${t('post.replyingTo', { defaultValue: 'Replying to' })} @${replyContextRow.label}`
            : t('post.replyingToUnknown', { defaultValue: 'Replying to a post' })}
        </Text>
      </View>
    );
    // The hover card previews a real handle. Without one there is nobody to
    // fetch, so the row renders as plain text instead of a dead target.
    contextRows.push(
      replyContextRow.authorHandle ? (
        <ProfileHoverCard key="reply" username={replyContextRow.authorHandle}>
          {replyRow}
        </ProfileHoverCard>
      ) : (
        <Fragment key="reply">{replyRow}</Fragment>
      ),
    );
  }

  // PostHeader offsets the avatar down by the context rows' total height to keep
  // it aligned with the name row. Mirror that exact offset here so the thread
  // line tracks the offset avatar instead of leaving a gap above it.
  const headerTopOffset = contextRows.length * (POST_CONTEXT_ROW_HEIGHT + HEADER_CONTENT_GAP);

  const hasPostBody = Boolean(
    spoilerText ||
      (!isContentGated &&
        (content.title || content.text || threadPosition || (corrections && viewPostId))),
  );
  const postBody = (
    <>
      {spoilerText ? (
        <ContentWarningView
          text={spoilerText}
          revealed={isContentWarningOpen}
          onToggle={toggleContentWarning}
        />
      ) : null}
      {content.title && !isContentGated ? (
        <BloomText
          variant="headline-semibold"
          accessibilityRole={titleLinkUrl ? 'link' : undefined}
          onPress={titleLinkUrl ? openTitleLink : undefined}
        >
          {content.title}
        </BloomText>
      ) : null}
      {(content.text || threadPosition) && !isContentGated ? (
        <PostContentText
          content={content}
          postId={viewPostId}
          detail={isDetailMain}
          previewChars={isDetailMain ? Infinity : undefined}
          overrideText={languageDisplayText}
          linkCards={linkCards}
          quotedUrls={quotedBodyLinks}
          trailingContent={
            threadPosition && !isNested ? (
              <Text>
                {'\u00A0'}
                <Text
                  className="bg-surface text-muted-foreground rounded-full text-[11px]"
                  accessibilityLabel={t('post.threadPosition', {
                    defaultValue: 'Post {{index}} of {{total}} in thread',
                    index: threadPosition.index,
                    total: threadPosition.total,
                  })}
                >
                  {` ${threadPosition.index}/${threadPosition.total} `}
                </Text>
              </Text>
            ) : undefined
          }
        />
      ) : null}
      {corrections && viewPostId && !isContentGated ? (
        <PostCorrectionNoticeView postId={viewPostId} count={corrections.count} />
      ) : null}
    </>
  );

  return (
    <>
      <Pressable
        className="group border-border"
        style={[
          !isNested && styles.postContainer,
          !isNested && {
            paddingTop: VPAD,
            paddingBottom: VPAD,
          },
          isNested && styles.nestedPostContainer,
          // Thread spacing adjustments
          isThreadParent && !isNested && { paddingBottom: 0, borderBottomWidth: 0 },
          isThreadChild &&
            !isThreadLastChild &&
            !isNested && { paddingBottom: 0, borderBottomWidth: 0 },
          attachedBelow && !isNested && { paddingBottom: 0, borderBottomWidth: 0 },
          isThreadChild && !isNested && { paddingTop: 4 },
          style,
        ]}
        accessibilityLabel={postAccessibilityLabel}
        // The row is one element type on every route (see `isTappable`), so
        // "is this a link" has to be carried by the props instead. A
        // non-tappable row must also leave the tab order: RNW gives every
        // `Pressable` `tabIndex=0`, and the focused detail post would
        // otherwise become a second `[aria-label][tabindex="0"]` match.
        focusable={isTappable}
        {...(isTappable ? { onPress: goToPost } : {})}
        {...(isThreadUnit
          ? {
              onHoverIn: () => {
                if (sliceKey) enterThreadHover(sliceKey, hoverOwner);
              },
              onHoverOut: () => {
                if (sliceKey) leaveThreadHover(hoverOwner, sliceKey);
              },
            }
          : {})}
      >
        {isThreadUnit && sliceKey ? (
          <ThreadHoverOverlayView sliceKey={sliceKey} owner={hoverOwner} visible={isTappable} />
        ) : isTappable ? (
          <SubtleHover />
        ) : null}
        {/* Thread line above avatar — connects from previous post's bottom.
                    Ends `headerTopOffset` below the top, leaving the same small gap
                    before the avatar as the below-avatar line has (tracking the
                    context-row offset that pushes the avatar down). */}
        {isThreadChild && !isNested && (
          <View
            style={{
              position: 'absolute',
              top: 0,
              left: THREAD_LINE_LEFT,
              width: THREAD_LINE_W,
              height: headerTopOffset + 4,
              borderRadius: THREAD_LINE_BORDER_RADIUS,
              zIndex: THREAD_LINE_Z_INDEX,
            }}
            className="bg-border"
          />
        )}
        {/* Thread line below avatar — connects to next post's top. Shifted
                    down by headerTopOffset so it starts at the offset avatar's bottom. */}
        {isThreadParent && !isNested && !isDetailMain && (
          <View
            style={{
              position: 'absolute',
              top: (isThreadChild ? 4 : VPAD) + POST_AVATAR_SIZE + 4 + headerTopOffset,
              left: THREAD_LINE_LEFT,
              width: THREAD_LINE_W,
              bottom: 0,
              borderRadius: THREAD_LINE_BORDER_RADIUS,
              zIndex: THREAD_LINE_Z_INDEX,
            }}
            className="bg-border"
          />
        )}
        {replyBranch && !isNested && (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              left: THREAD_LINE_LEFT - REPLY_BRANCH_INDENT,
              top: 0,
              width: REPLY_BRANCH_INDENT - POST_AVATAR_SIZE / 2 - 3,
              height: VPAD + headerTopOffset + POST_AVATAR_SIZE / 2,
              borderLeftWidth: THREAD_LINE_W,
              borderBottomWidth: THREAD_LINE_W,
              borderBottomLeftRadius: 8,
            }}
            className="border-border"
          />
        )}
        <View style={{ gap: headerToBlocksGap }}>
          <PostHeader
            user={{
              displayName: author.name?.displayName,
              handle: authorHandle || '',
              trustScore: author.trustScore,
              accountId: author.id,
              isFederated: author.isFederated,
              kind: author.kind,
              character: author.character,
              color: author.color,
              instance: author.instance,
            }}
            authors={bylineAuthors && bylineAuthors.length > 0 ? bylineAuthors : undefined}
            // `repostedBy` is the only boost that put THIS post in
            // front of the reader. `viewPost.boost` is the other
            // boost shape — the row IS the boost, so its author and
            // its actor are the same account and there is nothing to
            // pair or reorder; passing it would be a no-op wearing
            // the clothes of a rule.
            boostedBy={repostPlacement === 'headOnly' ? undefined : reposter}
            date={postDate}
            isEdited={metadata.isEdited}
            isPrivateMention={isPrivateMention(viewPost)}
            showBoost={Boolean(viewPost.repost) && !isNested}
            showReply={false}
            laneSlot={laneSlot}
            contextTop={contextRows.length > 0 ? contextRows : undefined}
            detail={isDetailMain}
            compact={isNested}
            avatarSize={isNested ? 20 : undefined}
            avatarSource={avatarSource}
            avatarVariant={avatarVariant}
            authorUserId={author.id || undefined}
            userHref={authorHref}
            postHref={openPostHref}
            onPressTime={recordOpen}
            nameAsHeading={isDetailMain}
            onPressAvatar={goToAuthorProfile}
            onPressName={prefetchAuthorProfile}
            onPressCollaborators={isCollab ? openCollaboratorsList : undefined}
            linkAuthors
            menu={
              viewPost ? (
                <Suspense fallback={null}>
                  <PostMenuContent
                    post={viewPost}
                    isPostDetail={isDetailMain}
                    source={feedDescriptor}
                    onOpenArticle={openArticleSheet}
                    onInsights={handleInsightsPress}
                  />
                </Suspense>
              ) : undefined
            }
            paddingHorizontal={HPAD}
          >
            {isDetailMain ? null : postBody}
          </PostHeader>
          {isDetailMain && hasPostBody && (
            <View style={{ paddingHorizontal: HPAD, gap: HEADER_CONTENT_GAP }}>{postBody}</View>
          )}

          {hasBelowHeaderBlocks && !isContentGated && (
            <View style={{ gap: SECTION_GAP }}>
              {hasValidLocation && location && (
                <View style={{ paddingLeft: contentLeftOffset, paddingRight: HPAD }}>
                  <PostLocationView location={location} />
                </View>
              )}

              {(repostUnavailable || quoteUnavailable) && !isContentGated && (
                <View style={{ paddingLeft: contentLeftOffset, paddingRight: HPAD }}>
                  <View className="border-border rounded-2xl border px-3 py-3">
                    <Text className="text-muted-foreground text-[14px]">
                      {quoteUnavailable
                        ? t('post.quoteUnavailable', {
                            defaultValue: 'This quoted post is unavailable',
                          })
                        : t('post.repostUnavailable', {
                            defaultValue: 'This post is no longer available',
                          })}
                    </Text>
                  </View>
                </View>
              )}

              {shouldRenderMediaBlock && !isContentGated && (
                <PostAttachmentsRow
                  sensitive={isSensitiveContent && !spoilerText}
                  media={mediaItems}
                  attachments={attachmentDescriptors}
                  nestedPost={nestedPost ?? null}
                  renderNestedPost={renderNestedPost}
                  leftOffset={contentLeftOffset}
                  pollData={pollData}
                  pollId={pollId ? String(pollId) : undefined}
                  nestingDepth={nestingDepth}
                  postId={viewPostId}
                  article={articleProp}
                  onArticlePress={hasArticle ? openArticleSheet : undefined}
                  event={eventProp}
                  room={roomProp}
                  onRoomPress={roomId ? handleRoomPress : undefined}
                  homiioCase={homiioCase}
                  vibbrEvent={vibbrEvent}
                  podcast={podcastContent}
                  job={jobContent}
                  location={location}
                  text={content.text}
                  documents={documents}
                  quotedUrls={quotedUrls}
                  // Only a quote card hands a width down. The card has no
                  // horizontal inset (see `nestedPostContainer`), so the row
                  // spans exactly that width, edge to edge like a feed row.
                />
              )}

              {communityNote?.status === 'shown' && !isNested && !isContentGated && (
                // Below everything the author posted, above the actions: the
                // note is context ABOUT the post, never part of it.
                <View style={{ paddingLeft: contentLeftOffset, paddingRight: HPAD }}>
                  {toElement(
                    CommunityNoteCard({
                      note: communityNote,
                      onPressAbout: openCommunityNoteAbout,
                    }),
                  )}
                </View>
              )}

              {!isNested && (
                <View style={{ paddingLeft: contentLeftOffset, paddingRight: HPAD }}>
                  <PostActions
                    t={t}
                    engagement={actionsEngagement}
                    isLiked={isLiked}
                    isDownvoted={isDownvoted}
                    isBoosted={isReposted}
                    isSaved={isSaved}
                    // Derived from the POST — the server's own verdict —
                    // so an affordance that would be refused is absent
                    // rather than present and refused.
                    onReply={postAcceptsReplies(viewPost) ? handleReply : undefined}
                    onRepost={handleRepost}
                    onLike={handleLike}
                    onDownvote={handleDownvote}
                    onSave={handleSave}
                    onShare={handleShare}
                    onSendInAllo={handleSendInAllo}
                    postId={viewPostId}
                    promotionAction={
                      viewPostId && viewPost.promotionBalance ? (
                        <BoostAction
                          postId={viewPostId}
                          authorId={author.id}
                          balance={viewPost.promotionBalance}
                          promotion={viewPost.paidPromotion}
                        />
                      ) : undefined
                    }
                    onTranslate={canTranslate ? toggleReaderTranslation : undefined}
                    onTranslateLongPress={openLanguagePicker}
                    isTranslated={isTranslated}
                    isTranslating={isTranslating}
                    onInsightsPress={isOwner && isDetailMain ? handleInsightsPress : undefined}
                  />
                </View>
              )}

              {/* Detail metadata stays below the unchanged action bar. */}
              {isDetailMain && (
                <PostDetailStats
                  timestampLabel={fullTimestamp}
                  likes={engagementSummary?.likes}
                  boosts={engagementSummary?.reposts}
                  quotes={metadata.quotesDisabled ? null : engagementSummary?.quotes}
                  saves={engagementSummary?.saves}
                  replyPermission={reportableReplyPermission(viewPost)}
                  quotesDisabled={metadata.quotesDisabled}
                  postId={viewPostId}
                  onLikesPress={openLikesList}
                  onBoostsPress={openRepostsList}
                  onQuotesPress={openQuotesList}
                />
              )}
            </View>
          )}
        </View>
      </Pressable>

      {articleContent ? (
        <Suspense fallback={null}>
          <PostArticleModal
            visible={isArticleModalVisible}
            onClose={closeArticleSheet}
            articleId={articleContent.articleId}
            title={articleContent.title}
            body={articleContent.body}
          />
        </Suspense>
      ) : null}
    </>
  );
};

const styles = StyleSheet.create({
  contextRowIcon: {
    marginLeft: -16,
    marginRight: 3,
  },
  postContainer: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  nestedPostContainer: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    // Vertical inset only: the header and body blocks carry their own HPAD,
    // with the compact avatar inline beside the name. The attachments
    // carousel runs to both edges of the card, which clips it at its border.
    // A horizontal padding here shifted the row off the text column and
    // stopped the carousel short of both sides.
    paddingVertical: NESTED_CARD_PADDING,
    overflow: 'hidden',
    // No top margin: the nested card's spacing from the outer header/content is
    // owned by the parent content column's flex `gap` (see PostItem render).
  },
});

/**
 * The props that place a post in its row rather than describe it. Checked on
 * BOTH paths below: the fast path used to trust an unchanged `post` reference
 * alone, so a row whose thread position, booster or pin changed around the same
 * post object — which FlashList recycling and a re-sliced page both produce —
 * kept drawing the old connector lines and "Reposted by".
 */
const rowPlacementEqual = (prevProps: PostItemProps, nextProps: PostItemProps): boolean =>
  prevProps.isNested === nextProps.isNested &&
  prevProps.nestingDepth === nextProps.nestingDepth &&
  prevProps.showPinned === nextProps.showPinned &&
  prevProps.isThreadParent === nextProps.isThreadParent &&
  prevProps.isThreadChild === nextProps.isThreadChild &&
  prevProps.isThreadLastChild === nextProps.isThreadLastChild &&
  prevProps.replyBranch === nextProps.replyBranch &&
  prevProps.attachedBelow === nextProps.attachedBelow &&
  prevProps.isPostDetail === nextProps.isPostDetail &&
  prevProps.threadPosition?.index === nextProps.threadPosition?.index &&
  prevProps.threadPosition?.total === nextProps.threadPosition?.total &&
  prevProps.feedDescriptor === nextProps.feedDescriptor &&
  prevProps.openPostEngagement === nextProps.openPostEngagement &&
  prevProps.sliceKey === nextProps.sliceKey &&
  prevProps.threadOpenId === nextProps.threadOpenId &&
  prevProps.isThread === nextProps.isThread &&
  // Same original post id can be reposted by different actors across rows;
  // compare the booster so a recycled row never shows a stale "Reposted by".
  prevProps.repostedBy?.id === nextProps.repostedBy?.id &&
  prevProps.repostPlacement === nextProps.repostPlacement &&
  prevProps.socialContext === nextProps.socialContext;

const MemoPostItem = React.memo(PostItemContent, (prevProps, nextProps) => {
  if (!rowPlacementEqual(prevProps, nextProps)) return false;
  // Fast path: same post reference.
  if (prevProps.post === nextProps.post) return true;

  const prev = prevProps.post;
  const next = nextProps.post;

  // The byline's membership, which nothing else here moves with. `authors`
  // changes for a post whose id, engagement and `updatedAt` are all unchanged:
  // a collaborator accepts an invite, or a channel account turns `signPosts`
  // on or off and its posts start (or stop) naming the human who wrote them.
  // Without this the row keeps the byline it first rendered until a reload.
  const prevAuthors = prev?.authors ?? [];
  const nextAuthors = next?.authors ?? [];
  if (prevAuthors.length !== nextAuthors.length) return false;
  for (let i = 0; i < prevAuthors.length; i++) {
    if (prevAuthors[i]?.id !== nextAuthors[i]?.id) return false;
    if (
      prevAuthors[i]?.kind !== nextAuthors[i]?.kind ||
      prevAuthors[i]?.character !== nextAuthors[i]?.character ||
      prevAuthors[i]?.color !== nextAuthors[i]?.color
    )
      return false;
  }

  // Compare identity and key engagement/viewer state
  return (
    prev?.id === next?.id &&
    prev?.user?.kind === next?.user?.kind &&
    prev?.user?.character === next?.user?.character &&
    prev?.user?.color === next?.user?.color &&
    prev?.user?.trustScore === next?.user?.trustScore &&
    // Hydration and access changes can add/remove an embedded post without
    // editing the quoting parent. Never retain a missing or revoked quote.
    prev?.quotedPost === next?.quotedPost &&
    prev?.quotedPostUnavailable === next?.quotedPostUnavailable &&
    prev?.originalPost === next?.originalPost &&
    prev?.repost === next?.repost &&
    prev?.promotionBalance === next?.promotionBalance &&
    prev?.paidPromotion?.adId === next?.paidPromotion?.adId &&
    prev?.viewerState?.isLiked === next?.viewerState?.isLiked &&
    prev?.viewerState?.isDownvoted === next?.viewerState?.isDownvoted &&
    prev?.viewerState?.isReposted === next?.viewerState?.isReposted &&
    prev?.viewerState?.isSaved === next?.viewerState?.isSaved &&
    prev?.engagement?.likes === next?.engagement?.likes &&
    prev?.engagement?.downvotes === next?.engagement?.downvotes &&
    prev?.engagement?.reposts === next?.engagement?.reposts &&
    prev?.engagement?.replies === next?.engagement?.replies &&
    prev?.metadata?.updatedAt === next?.metadata?.updatedAt &&
    // A lane move is not an edit — the server writes no `updatedAt` for it,
    // deliberately (`PATCH /posts/:id/lane` sets no `isEdited` and carries no
    // edit window). So the lane is compared on its own rather than riding an
    // implicit coupling to a timestamp that does not move with it.
    prev?.lane?.id === next?.lane?.id
  );
});

// Quotes already have their data and use the same loaded post component. Keep
// this renderer stable: no deferred empty card, import cycle or per-row hook.
const renderNestedPost: NestedPostRenderer = (post, nestingDepth, openPostEngagement) => (
  <MemoPostItem
    post={post}
    isNested
    nestingDepth={nestingDepth}
    openPostEngagement={openPostEngagement}
  />
);

export default MemoPostItem;
