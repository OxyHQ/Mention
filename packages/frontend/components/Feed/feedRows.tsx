import type React from 'react';
import { Suspense, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type { useRouter } from '@/lib/navigation/router';
import type {
  FeedType,
  HydratedPost,
  HydratedPostSummary,
  PostUser,
  Reply,
  FeedRepost as Boost,
  FeedInterstitialSlot,
  FeedPostSlice,
  FeedSliceReason,
} from '@mention/shared-types';
import PostItem from './PostItem';
import { PostErrorBoundary } from './PostErrorBoundary';
import { RecommendationSlot } from './interstitials/RecommendationSlot';
import { enterThreadHover, leaveThreadHover } from '@/stores/threadHoverStore';
import { ThreadHoverOverlay } from './ThreadHoverOverlay';
import { createLogger } from '@oxy.so/core/logger';
import { getItemKey, deduplicateItems, buildReplyTree, type ReplyNode } from '@/utils/feedUtils';
import { THREAD_LINE_WIDTH, THREAD_LINE_Z_INDEX } from '@/components/Compose/composeLayout';
import { POST_ITEM_SPACING, POST_AVATAR_SIZE, REPLY_BRANCH_INDENT } from '@/styles/shared';
import { useTranslation } from 'react-i18next';
import type { OpenPostPanel } from '@/components/Post/postEngagementContext';

/**
 * Shared feed-row model + render helpers used by BOTH the native (FlashList)
 * and web (window-virtualizer) Feed implementations. Keeping the row-transform
 * and renderer in ONE place guarantees native and web build identical rows from
 * the same `useFeedState` data — only the scroll host differs per platform.
 *
 * This module is platform-agnostic: it must never touch `window`/`document` or
 * any web-only API, because the native bundle imports it.
 */

// Type alias for feed items (what PostItem expects)
export type FeedItem = HydratedPost | Reply | Boost;

/**
 * Local-only fields used for "my recent post to top" sorting. They are added by
 * the cache/optimistic-write boundary and never appear on the API DTO.
 */
type FeedItemProbe = FeedItem & {
  isLocalNew?: boolean;
  date?: string;
};

// A post row: one hydrated post plus its thread state.
export interface PostFeedRow {
  kind: 'post';
  item: FeedItem;
  sliceKey: string;
  isThreadParent: boolean;
  isThreadChild: boolean;
  isThreadLastChild: boolean;
  isIncompleteThread: boolean;
  sliceReason?: FeedSliceReason;
  socialContext?: FeedPostSlice['socialContext'];
  nestingDepth: number;
  truncatedChildCount: number;
  /** Ancestor trunks that continue to another sibling after this subtree. */
  replyBranch?: { continuingDepths: number[]; endsGroup: boolean };
  /**
   * For rows that belong to a real multi-post thread (slice with >1 item), the
   * post every row of it opens: the slice's SUBJECT. For a reply slice — a reply
   * or a reposted reply under its parent — that is the reply, whose detail shows
   * the parent chain above it; for a self-thread it is the root, whose detail
   * shows the continuations below. Opening the parent of a reply slice would
   * bury the reply the reader tapped among that parent's replies. Undefined for
   * standalone posts (single-item slices), which open their own detail.
   */
  threadOpenId?: string;
  /**
   * A boosted reply arrives as `[parent, boost]`, and its "Reposted by" belongs
   * above the whole thread, not between the parent and the reply: the head row
   * carries the reposter, and the boost row is told the line is already drawn.
   */
  headReposter?: PostUser;
  repostShownAbove?: boolean;
}

/** The reposter of a pure boost row whose original is present, else undefined. */
function repostActorOf(post: FeedItem | undefined): PostUser | undefined {
  const repost = (post as { repost?: { originalPost?: unknown; actor?: PostUser } } | undefined)
    ?.repost;
  return repost?.originalPost ? repost.actor : undefined;
}

// A recommendation card spliced between post slices. The row carries only the
// server's PLACEMENT (which kind of card, and where); the card component fetches
// its own content, so the feed never blocks on recommendation data.
export interface InterstitialFeedRow {
  kind: 'interstitial';
  slot: FeedInterstitialSlot;
  /**
   * Position among ALL interstitials of the accumulated feed (0, 1, 2 …). The
   * card pages its content off this, so consecutive cards of the same kind
   * don't show the same suggestions.
   */
  ordinal: number;
}

// The unit both list implementations render.
export type FeedRow = PostFeedRow | InterstitialFeedRow;

export const MAX_THREAD_NESTING_DEPTH = 3;

export { boundFeedRows, canLoadMoreFeed } from './feedPaging';

const logger = createLogger('Feed');

export interface BuildFeedRowsParams {
  /** A post already rendered in the leading section. */
  leadingPostId?: string;
  slices?: FeedPostSlice[];
  socialContexts?: NonNullable<FeedPostSlice['socialContext']>[];
  items: HydratedPost[];
  type: FeedType;
  currentUserId?: string;
  blockedSet: ReadonlySet<string>;
  hiddenRecommendations?: ReadonlySet<string>;
  /** Narrow a shared timeline on the reader, before calculating thread geometry. */
  postFilter?: (post: FeedItem) => boolean;
  threaded?: boolean;
  threadPostId?: string;
  /** Server-decided recommendation-card placements for the accumulated feed. */
  interstitials?: FeedInterstitialSlot[];
}

/**
 * Splice the server's recommendation slots into the post rows: a slot renders
 * directly after the LAST row of the slice it is anchored to, so a card never
 * lands inside a thread.
 *
 * A slot whose anchor slice produced no row — its posts were all dropped by the
 * blocked-author filter — is DISCARDED, never re-anchored: a card must not drift
 * to an unrelated position just because the client filtered a post.
 *
 * `ordinal` numbers the slots actually emitted, in feed order.
 */
function spliceInterstitials(
  rows: PostFeedRow[],
  interstitials?: FeedInterstitialSlot[],
): FeedRow[] {
  if (!interstitials || interstitials.length === 0 || rows.length === 0) return rows;

  const slotsByAnchor = new Map<string, FeedInterstitialSlot[]>();
  for (const slot of interstitials) {
    const anchored = slotsByAnchor.get(slot.afterSliceKey);
    if (anchored) {
      anchored.push(slot);
    } else {
      slotsByAnchor.set(slot.afterSliceKey, [slot]);
    }
  }

  // Last row index of every anchored slice. A thread slice yields several rows;
  // the card belongs after the whole thread, not between its posts.
  const anchorRowIndex = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    const { sliceKey } = rows[i];
    if (slotsByAnchor.has(sliceKey)) anchorRowIndex.set(sliceKey, i);
  }

  const out: FeedRow[] = [];
  let ordinal = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    out.push(row);
    if (anchorRowIndex.get(row.sliceKey) !== i) continue;
    const slots = slotsByAnchor.get(row.sliceKey);
    if (!slots) continue;
    for (const slot of slots) {
      out.push({ kind: 'interstitial', slot, ordinal });
      ordinal += 1;
    }
  }
  return out;
}

/**
 * Final virtualizer-safety boundary. Upstream page normalization should already
 * make every post/slot unique, but this guarantees React/FlashList never receive
 * duplicate row keys if a legacy cache or malformed response bypasses it.
 */
export function ensureUniqueFeedRows(rows: FeedRow[]): FeedRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = feedRowKey(row);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The post a row actually DRAWS: a boost row renders its original (see
 * `renderPostRow`), every other row renders itself.
 */
export function displayedPostId(item: FeedItem): string {
  const original = (item as { repost?: { originalPost?: { id?: string } | null } }).repost
    ?.originalPost;
  return original?.id ? String(original.id) : getItemKey(item);
}

/**
 * One post is drawn once per feed.
 *
 * A boost and the post it boosts are two feed entries with two ids, so the id
 * dedupe keeps both, and a profile that boosted its own post drew that post
 * twice in a row: "Reposted by you" and then the original again (#1140). Two
 * accounts boosting the same post did the same on Home. The FIRST occurrence in
 * feed order wins — on a profile that is the boost, which is newer and carries
 * the "Reposted by" context — which is how X treats a repost of your own post
 * and how Bluesky's feed tuner dedupes reposts.
 *
 * Only a STANDALONE entry is dropped. A post that recurs inside a multi-post
 * thread slice stays, because removing it would break the thread it belongs to.
 */
function isRedrawOfShownPost(item: FeedItem, shown: Set<string>): boolean {
  return shown.has(displayedPostId(item));
}

/**
 * Transform slices (or flat items) into {@link FeedRow}s with thread state, then
 * splice in the server's recommendation cards. Pure: it decides only WHERE a card
 * goes, never what is inside it — which is what keeps the `useDeepCompareMemo`
 * wrapper around it correct.
 */
export function buildFeedRows({
  slices,
  socialContexts,
  items: src,
  type,
  currentUserId,
  blockedSet,
  hiddenRecommendations,
  threaded,
  threadPostId,
  interstitials: placements,
  leadingPostId,
  postFilter,
}: BuildFeedRowsParams): FeedRow[] {
  // Recommendations in the parent timeline do not belong to a scoped result set.
  const interstitials = postFilter ? undefined : placements;
  // If we have slices, transform them into FeedRows with thread state
  if (slices && slices.length > 0) {
    const rows: PostFeedRow[] = [];
    const seenPostIds = new Set<string>();
    const shownPostIds = new Set<string>();
    for (const slice of slices) {
      // A ranking boundary can overlap the preceding page. Normalize every
      // slice before deriving thread flags so removing a duplicate parent or
      // child cannot leave impossible thread positions behind.
      const uniqueSliceItems = slice.items.filter((sliceItem) => {
        const post = sliceItem.post as FeedItem;
        if (!post?.id || (postFilter && !postFilter(post))) return false;
        if (hiddenRecommendations?.size && hiddenRecommendations.has(displayedPostId(post)))
          return false;
        if (leadingPostId && displayedPostId(post) === leadingPostId) return false;
        if (blockedSet.size > 0) {
          const authorId = post.user?.id;
          if (authorId && blockedSet.has(authorId)) return false;
        }
        const postId = getItemKey(post);
        if (!postId || seenPostIds.has(postId)) return false;
        if (slice.items.length === 1 && isRedrawOfShownPost(post, shownPostIds)) return false;
        seenPostIds.add(postId);
        return true;
      });
      if (uniqueSliceItems.length === 0) continue;
      for (const sliceItem of uniqueSliceItems) {
        shownPostIds.add(displayedPostId(sliceItem.post as FeedItem));
      }

      // Real threads (multi-post slices) open as one unit, at their subject
      // (see `threadOpenId`). Standalone slices (one item) leave it undefined.
      const context = postFilter ? uniqueSliceItems : slice.items;
      const subject = slice.reason?.type === 'replyContext' ? context.at(-1) : context[0];
      const threadOpenId =
        context.length > 1 && subject ? displayedPostId(subject.post as FeedItem) : undefined;
      const lastIndex = uniqueSliceItems.length - 1;
      const sliceReposter =
        lastIndex > 0 ? repostActorOf(uniqueSliceItems[lastIndex]?.post as FeedItem) : undefined;
      for (let i = 0; i < uniqueSliceItems.length; i++) {
        const sliceItem = uniqueSliceItems[i];
        const post = sliceItem.post as FeedItem;

        rows.push({
          kind: 'post',
          item: post,
          sliceKey: slice._sliceKey,
          isThreadParent: i < uniqueSliceItems.length - 1,
          isThreadChild: i > 0,
          isThreadLastChild: i === uniqueSliceItems.length - 1 && i > 0,
          isIncompleteThread: slice.isIncompleteThread,
          sliceReason: slice.reason,
          socialContext:
            slice.socialContext?.postId === displayedPostId(post) &&
            !slice.socialContext.actors.some((actor) => blockedSet.has(actor.id))
              ? slice.socialContext
              : undefined,
          nestingDepth: 0,
          truncatedChildCount: 0,
          threadOpenId,
          ...(sliceReposter && i === 0 && { headReposter: sliceReposter }),
          ...(sliceReposter && i === lastIndex && { repostShownAbove: true }),
        });
      }
    }
    return ensureUniqueFeedRows(spliceInterstitials(rows, interstitials));
  }

  // Fallback: wrap flat items into single-post FeedRows (no thread state)
  if (src.length === 0) return [];

  const deduped = deduplicateItems(src, getItemKey);
  const visible =
    postFilter || blockedSet.size > 0 || hiddenRecommendations?.size
      ? deduped.filter((item) => {
          if (postFilter && !postFilter(item)) return false;
          if (hiddenRecommendations?.has(displayedPostId(item))) return false;
          const authorId = item.user?.id;
          return authorId ? !blockedSet.has(authorId) : true;
        })
      : deduped;
  // A thread's replies never carry boosts; the one-draw rule is for feeds.
  const shownPostIds = new Set<string>();
  const filteredByPrivacy = threaded
    ? visible
    : visible.filter((item) => {
        if (leadingPostId && displayedPostId(item) === leadingPostId) return false;
        if (isRedrawOfShownPost(item, shownPostIds)) return false;
        shownPostIds.add(displayedPostId(item));
        return true;
      });

  // Threaded mode: build reply tree and flatten with nesting depth
  if (threaded && threadPostId && filteredByPrivacy.length > 0) {
    const tree = buildReplyTree(filteredByPrivacy, threadPostId);
    const rows: PostFeedRow[] = [];

    const flattenNode = (node: ReplyNode, depth: number, continuingDepths: number[]) => {
      const item = node.reply;
      const isTruncated = depth >= MAX_THREAD_NESTING_DEPTH && node.children.length > 0;

      rows.push({
        kind: 'post',
        item,
        sliceKey: getItemKey(item),
        isThreadParent: node.children.length > 0 && !isTruncated,
        isThreadChild: false,
        isThreadLastChild: false,
        isIncompleteThread: isTruncated || (item.engagement?.replies ?? 0) > node.children.length,
        nestingDepth: depth,
        truncatedChildCount: isTruncated
          ? Math.max(node.children.length, item.engagement?.replies ?? 0)
          : Math.max(0, (item.engagement?.replies ?? 0) - node.children.length),
        replyBranch: { continuingDepths, endsGroup: false },
      });

      if (!isTruncated) {
        node.children.forEach((child, index) => {
          flattenNode(
            child,
            depth + 1,
            index < node.children.length - 1 ? [...continuingDepths, depth] : continuingDepths,
          );
        });
      }
    };

    for (const node of tree) {
      flattenNode(node, 0, []);
      const last = rows[rows.length - 1];
      if (last.replyBranch) last.replyBranch.endsGroup = true;
    }

    return ensureUniqueFeedRows(spliceInterstitials(rows, interstitials));
  }

  // Sort recent user posts to top for for_you feed
  let finalItems = filteredByPrivacy;
  if (type === 'for_you' && currentUserId && filteredByPrivacy.length > 0) {
    const now = Date.now();
    const THRESHOLD_MS = 60 * 1000;
    const mineNow: { item: FeedItem; ts: number }[] = [];
    const others: FeedItem[] = [];

    for (const item of filteredByPrivacy) {
      const probe = item as FeedItemProbe;
      const ownerId = probe.user?.id;
      if (probe.isLocalNew || ownerId === currentUserId) {
        const d = probe.date;
        const ts = d ? Date.parse(d) : 0;
        if (ts && now - ts <= THRESHOLD_MS) {
          mineNow.push({ item, ts });
        } else {
          others.push(item);
        }
      } else {
        others.push(item);
      }
    }

    if (mineNow.length > 0) {
      mineNow.sort((a, b) => b.ts - a.ts);
      finalItems = [...mineNow.map((x) => x.item), ...others];
    }
  }

  const socialContextsByPost = new Map(
    socialContexts
      ?.filter((context) => !context.actors.some((actor) => blockedSet.has(actor.id)))
      .map((context) => [context.postId, context]),
  );
  const flatRows: PostFeedRow[] = finalItems.map((item) => ({
    kind: 'post',
    item,
    sliceKey: getItemKey(item),
    socialContext: socialContextsByPost.get(displayedPostId(item)),
    isThreadParent: false,
    isThreadChild: false,
    isThreadLastChild: false,
    isIncompleteThread: false,
    nestingDepth: 0,
    truncatedChildCount: 0,
  }));

  return ensureUniqueFeedRows(spliceInterstitials(flatRows, interstitials));
}

/** Stable key for a feed row (slice-scoped for posts, server-issued for cards). */
export function feedRowKey(row: FeedRow): string {
  if (row.kind === 'interstitial') return row.slot.key;
  const itemId = getItemKey(row.item);
  return row.sliceKey !== itemId ? `${row.sliceKey}:${itemId}` : itemId;
}

/**
 * Recycle/type bucket for a feed row. Used by FlashList recycling on native.
 * Each interstitial kind gets its own bucket, so a recommendation card can never
 * be recycled onto a post cell (nor onto a card of a different kind).
 */
export function feedRowType(row: FeedRow): string {
  if (row.kind === 'interstitial') return `interstitial:${row.slot.kind}`;
  if (row.nestingDepth > 0) return `nested_${row.nestingDepth}`;
  if (row.isThreadParent) return 'threadParent';
  if (row.isThreadChild) return 'threadChild';
  const item = row.item;
  if (item.repost) return 'repost';
  if (item.quotedPost) return 'quote';
  if (item.parentPostId) return 'reply';
  return 'post';
}

export interface RenderFeedRowDeps {
  router: ReturnType<typeof useRouter>;
  threadLineColor: string;
  openPostEngagement?: OpenPostPanel | null;
  /**
   * Descriptor of the feed this row belongs to. Threaded into `PostItem` so a
   * tap that opens the post detail reports a `click` interaction attributed to
   * the originating feed, and into `FeedInterstitial` so a recommendation card's
   * events are attributed to the feed it interrupted. Absent for non-feed
   * renders (e.g. embedded lists), which report nothing.
   */
  feedDescriptor?: string;
}

/**
 * The "Show this thread" affordance below an incomplete thread's last post.
 * It participates in the thread-wide hover unit: hovering it lights up every
 * post of the thread (and itself), and hovering any post lights it up too. Its
 * own subscription is scoped via a zustand selector so it only re-renders when
 * THIS slice's active state flips. A standalone component (not inline in
 * `renderFeedRow`, which is a plain function) so the hook is tracked by React.
 */
const ShowThreadLink: React.FC<{ sliceKey: string; onPress: () => void }> = ({
  sliceKey,
  onPress,
}) => {
  const [hoverOwner] = useState(() => ({}));
  return (
    <Pressable
      className="border-border"
      style={styles.showThreadLink}
      onPress={onPress}
      onHoverIn={Platform.OS === 'web' ? () => enterThreadHover(sliceKey, hoverOwner) : undefined}
      onHoverOut={Platform.OS === 'web' ? () => leaveThreadHover(hoverOwner, sliceKey) : undefined}
    >
      {Platform.OS === 'web' && <ThreadHoverOverlay sliceKey={sliceKey} owner={hoverOwner} />}
      <Text className="text-primary text-sm font-medium">Show this thread</Text>
    </Pressable>
  );
};

/**
 * Render a single feed row (PostItem + thread/slice affordances, or a
 * recommendation card). Shared by both platform Feed implementations so the row
 * markup never diverges.
 */
export function renderFeedRow(
  row: FeedRow,
  { router, threadLineColor, feedDescriptor, openPostEngagement }: RenderFeedRowDeps,
): React.ReactElement | null {
  if (row.kind === 'interstitial') {
    // Keyed by slot: FlashList recycles a cell across rows of the same type,
    // and a card that inherited another card's instance would inherit its
    // dismissals, its carousel's scroll position and its "impression already
    // reported" flag — so the second card of a kind would never count as seen.
    return (
      <Suspense key={row.slot.key} fallback={null}>
        <RecommendationSlot slot={row.slot} ordinal={row.ordinal} feedDescriptor={feedDescriptor} />
      </Suspense>
    );
  }

  const post = row.item;
  if (!post?.id) {
    logger.warn('Invalid post item', { post });
    return null;
  }

  const showThreadLink = row.isIncompleteThread && row.isThreadLastChild;
  const showMoreReplies = row.isIncompleteThread && row.truncatedChildCount > 0;
  // No reply-context plumbing here on purpose. "Replying to @…" is a property of
  // the POST (`post.replyContext`, filled for every reply during hydration), and
  // `PostItem` reads it directly — so it renders the same on this row, on a flat
  // row the server never sliced, and on the screens that call `PostItem` without
  // going through here at all. Deriving it from `row.sliceReason` is what tied
  // the header to the handful of feeds whose definition opts into reply slicing.
  const nestPadding =
    row.nestingDepth > 0 ? { paddingLeft: REPLY_BRANCH_INDENT * row.nestingDepth } : undefined;

  // PURE repost (boost): render the ORIGINAL post directly (its author, content,
  // media, actions) with a "Reposted by X" context row on top — NOT the original
  // nested inside an empty boost shell. The post id, thread links, and error
  // boundary all target the ORIGINAL so engagement and tap-to-open hit it. Quote
  // posts carry `quotedPost` (not `boost`) and are untouched. If the boost's
  // original is missing (deleted), fall back to rendering the boost item as-is.
  const repostCtx = (
    post as { repost?: { originalPost?: HydratedPostSummary | null; actor?: PostUser } }
  ).repost;
  const repostedOriginal = repostCtx?.originalPost;
  const renderedPost: FeedItem = repostedOriginal ?? post;
  const renderedPostId = renderedPost.id;

  const content = (
    <PostErrorBoundary postId={renderedPostId}>
      <PostItem
        post={renderedPost}
        isThreadParent={row.isThreadParent}
        isThreadChild={row.isThreadChild}
        isThreadLastChild={row.isThreadLastChild}
        attachedBelow={showThreadLink || Boolean(row.replyBranch && !row.replyBranch.endsGroup)}
        replyBranch={Boolean(row.replyBranch && row.nestingDepth > 0)}
        style={row.replyBranch ? styles.branchPost : undefined}
        nestingDepth={row.nestingDepth}
        repostedBy={row.headReposter ?? (repostedOriginal ? repostCtx?.actor : undefined)}
        repostPlacement={
          row.headReposter ? 'headOnly' : row.repostShownAbove ? 'shownAbove' : undefined
        }
        socialContext={row.socialContext}
        feedDescriptor={feedDescriptor}
        sliceKey={row.sliceKey}
        threadOpenId={row.threadOpenId}
        isThread={Boolean(row.threadOpenId)}
        openPostEngagement={openPostEngagement}
      />
      {showThreadLink && (
        <ShowThreadLink
          sliceKey={row.sliceKey}
          onPress={() => router.push(`/p/${renderedPostId}`)}
        />
      )}
      {showMoreReplies && (
        <MoreRepliesLink
          onPress={() => router.push(`/p/${renderedPostId}`)}
          lineColor={row.isThreadParent ? threadLineColor : undefined}
        />
      )}
    </PostErrorBoundary>
  );

  if (row.replyBranch) {
    return (
      <View
        className="border-border"
        style={[styles.nestedRow, nestPadding, row.replyBranch.endsGroup && styles.branchSeparator]}
      >
        {row.replyBranch.continuingDepths.map((depth) => (
          <View
            key={depth}
            pointerEvents="none"
            style={[
              styles.nestedThreadLine,
              {
                left:
                  POST_ITEM_SPACING.HPAD +
                  POST_AVATAR_SIZE / 2 -
                  THREAD_LINE_WIDTH / 2 +
                  depth * REPLY_BRANCH_INDENT,
                backgroundColor: threadLineColor,
              },
            ]}
          />
        ))}
        {content}
      </View>
    );
  }

  return content;
}

function MoreRepliesLink({ onPress, lineColor }: { onPress: () => void; lineColor?: string }) {
  const { t } = useTranslation();
  return (
    <Pressable accessibilityRole="button" style={styles.showMoreReplies} onPress={onPress}>
      {lineColor && (
        <View
          pointerEvents="none"
          style={[
            styles.nestedThreadLine,
            {
              left: POST_ITEM_SPACING.HPAD + POST_AVATAR_SIZE / 2 - THREAD_LINE_WIDTH / 2,
              backgroundColor: lineColor,
            },
          ]}
        />
      )}
      <Text className="text-primary text-sm font-medium">
        {t('post.viewConversation', { defaultValue: 'View conversation' })}
      </Text>
    </Pressable>
  );
}

export const feedRowStyles = StyleSheet.create({
  container: {
    flex: 1,
    minHeight: 0,
  },
  list: {
    flex: 1,
    minHeight: 0,
  },
  listEmbedded: {
    // When embedded inside a parent ScrollView (scrollEnabled=false),
    // avoid flex: 1 so the list sizes to its content instead of collapsing.
    minHeight: 0,
  },
  listContent: {
    flexGrow: 0,
    alignSelf: 'stretch',
  },
});

const styles = StyleSheet.create({
  showThreadLink: {
    paddingVertical: 10,
    // Align with PostItem content (after avatar): HPAD + AVATAR_SIZE + AVATAR_GAP = 64
    paddingLeft: POST_ITEM_SPACING.AVATAR_OFFSET,
    paddingRight: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  nestedRow: {
    position: 'relative',
  },
  nestedThreadLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: THREAD_LINE_WIDTH,
    zIndex: THREAD_LINE_Z_INDEX,
  },
  branchPost: {
    borderBottomWidth: 0,
  },
  branchSeparator: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  showMoreReplies: {
    paddingVertical: 10,
    paddingLeft: POST_ITEM_SPACING.AVATAR_OFFSET,
    paddingRight: 12,
  },
});
