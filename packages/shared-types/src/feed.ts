/**
 * Feed types for Mention social network
 * Shared between frontend and backend
 */

import type { HydratedPost, PostContentInput, PostVisibility, PostUser } from './post';

export interface Reply extends HydratedPost {
  postId?: string;
}

export interface FeedRepost extends HydratedPost {
  originalPostId?: string;
}

/** Following defaults to chronological; relevance is an explicit reader choice. */
export const FOLLOWING_FEED_SORTS = ['chronological', 'relevance'] as const;
export type FollowingFeedSort = (typeof FOLLOWING_FEED_SORTS)[number];
export function isFollowingFeedSort(value: unknown): value is FollowingFeedSort {
  return value === 'chronological' || value === 'relevance';
}

// Feed types and actions
export type FeedType =
  | 'posts'
  | 'media'
  | 'replies'
  | 'quotes'
  | 'likes'
  | 'reposts'
  // The old name of 'reposts' (docs/repost-rename.md); the server still accepts it.
  | 'boosts'
  | 'mentions'
  | 'mixed'
  | 'for_you'
  | 'following'
  | 'saved'
  | 'explore'
  | 'videos'
  | 'custom'
  | 'hashtag'
  | 'topic'
  | 'trend'
  | 'trending'
  | 'mutuals'
  | 'friends_popular'
  | 'friends_of_friends';

export type PostAction = 'reply' | 'repost' | 'like' | 'share';

export interface FeedResponse {
  items: HydratedPost[];
  hasMore: boolean;
  nextCursor?: string;
  totalCount: number;
  /**
   * Set to `true` when the feed is still being populated asynchronously
   * (e.g. a federated user's ActivityPub outbox is syncing in the background).
   * Clients should show a brief loading state and refetch shortly after.
   */
  pending?: boolean;
}

// Feed request and filtering
export interface FeedRequest {
  type: FeedType;
  cursor?: string;
  limit?: number;
  userId?: string;
  filters?: FeedFilters;
}

export interface FeedFilters {
  includeReplies?: boolean;
  includeBoosts?: boolean;
  includeMedia?: boolean;
  includeSensitive?: boolean;
  language?: string;
  dateFrom?: string;
  dateTo?: string;
}

// API request types
export interface CreateReplyRequest {
  postId: string;
  content: PostContentInput;
  visibility?: PostVisibility;
  mentions?: string[];
  hashtags?: string[];
}

export interface CreateRepostRequest {
  originalPostId: string;
  content?: PostContentInput;
  visibility?: PostVisibility;
  mentions?: string[];
  hashtags?: string[];
}

export interface LikeRequest {
  postId: string;
  type: 'post' | 'reply' | 'boost';
}

export interface UnlikeRequest {
  postId: string;
  type: 'post' | 'reply' | 'boost';
}

// Thread slicing types for grouped feed rendering

export interface FeedSliceItem {
  post: HydratedPost;
  isThreadParent: boolean;
  isThreadChild: boolean;
  isThreadLastChild: boolean;
}

export type FeedSliceReason =
  // 'boost' is the old name of 'repost' (docs/repost-rename.md); readers accept both.
  | { type: 'boost' | 'repost'; actor: PostUser }
  /**
   * The slice's LAST item is a reply. The parent post is prepended as the first
   * item when it is available; when it is not — already rendered higher in the
   * page, unpublished, or (for a federated reply whose `inReplyTo` never
   * resolved) absent from our database entirely — the slice carries the reply
   * alone.
   *
   * This reason is a GROUPING fact: "the parent was prepended into this slice".
   * It is NOT how the renderer learns that a post is a reply, and it does not
   * name the parent's author — that is {@link HydratedPost.replyContext}, which
   * rides on the post and therefore reaches every surface, including the feeds
   * whose definition never opts into reply-context slicing and the response
   * paths that emit no slices at all. Keeping the author here as well would be a
   * second carrier for one fact, and the two would drift.
   *
   * The reason is still present when no parent could be prepended, because the
   * `hideReplies` tuner filters on it.
   */
  | { type: 'replyContext' }
  | { type: 'selfThread' };

export interface FeedPostSlice {
  _sliceKey: string;
  items: FeedSliceItem[];
  isIncompleteThread: boolean;
  reason?: FeedSliceReason;
  /** Viewer-scoped evidence, independent from thread/boost grouping. Never store on a post. */
  socialContext?: {
    type: 'likedBy' | 'boostedBy';
    /** The exact post liked, not a prepended parent or another item in the slice. */
    postId: string;
    /** At most three eligible followed actors with public positive likes or public published boosts. */
    actors: PostUser[];
    /** Current distinct eligible followed actors for this action within the bounded window/network. */
    total: number;
  };
}

// Feed interstitials — recommendation cards spliced between post slices

/**
 * The kinds of recommendation card the feed can carry.
 *
 * `similarAccounts` is the PROFILE-feed card ("accounts similar to the profile
 * you are viewing"). It is the only kind driven by the feed's SUBJECT rather
 * than the viewer's own graph, and it is the only one that carries `subjectId`.
 *
 * `trendingTopics` is the only kind whose content the client already HAS — the
 * trends store is global, socket-driven and polling — so it costs no fetch. It
 * is also the only kind that works with an empty follow graph, which is why it
 * is planned for cold and warm viewers and not for dense ones.
 */
export type FeedInterstitialKind =
  | 'suggestedUsers'
  | 'suggestedFeeds'
  | 'suggestedStarterPacks'
  | 'similarAccounts'
  | 'trendingTopics';

/**
 * A recommendation card's PLACEMENT, not its content. The server decides which
 * kind of card goes where (a synchronous, I/O-free computation off the viewer's
 * follow-graph density); the client lazily fetches what goes inside it from the
 * dedicated, already-cached recommendation endpoints. A feed response therefore
 * never blocks on recommendation data.
 *
 * Slots live at the TOP LEVEL of the response, never inside `slices[].items` —
 * that array is flattened into `items[]` (`FeedResponseBuilder`) and must stay
 * strictly posts for every existing client.
 */
export interface FeedInterstitialSlot {
  /** Stable row key. Survives re-renders; changes when the feed is refreshed. */
  key: string;
  kind: FeedInterstitialKind;
  /**
   * The slot renders directly AFTER the slice with this key. Anchored by slice
   * key rather than index because the client drops slices of its own accord
   * (blocked authors). A slot whose anchor slice is absent is discarded.
   */
  afterSliceKey: string;
  /**
   * The profile the suggestions are ABOUT — set only for `similarAccounts`, where
   * the card answers "who is like the account whose feed you're reading". Never
   * the viewer: the server drops the card on your own profile.
   */
  subjectId?: string;
}

/**
 * What a viewer did with a recommendation card. Reported to
 * `POST /feed/mtn/interstitial-events`, NOT to the post-interaction route: that
 * one requires a `postUri` and feeds post ranking, so card events would corrupt
 * author/topic affinity with engagement that never touched a post.
 *
 * These land as low-cardinality COUNTERS, never per-row documents — the point is
 * "are people following anyone from the feed", not who followed whom.
 */
export type FeedInterstitialEventName =
  | 'impression'
  | 'click'
  | 'follow'
  | 'subscribe'
  | 'use'
  | 'dismiss'
  | 'seeMore';

export interface FeedInterstitialEventInput {
  feedDescriptor: string;
  slotKey: string;
  kind: FeedInterstitialKind;
  event: FeedInterstitialEventName;
  /** Zero-based index of the item within the card. Absent for card-level events. */
  position?: number;
}

/**
 * What a viewer did with a POST in a feed. Unlike the card events above these
 * DO feed post ranking (view counts, dwell, author/topic affinity), so every one
 * of them carries the `postUri` it is attributed to.
 *
 * This union is the single source of truth for both ends of
 * `POST /feed/mtn/interactions` — the client emitter and the server validator
 * previously each kept their own copy and had already drifted (`report` existed
 * only on the server).
 */
export type FeedInteractionEventName =
  | 'impression'
  | 'click'
  | 'like'
  | 'reply'
  | 'boost'
  | 'repost' // the new name of 'boost' (docs/repost-rename.md); both are accepted
  | 'save'
  | 'report';

export interface RankedFeedInteractionInput {
  feedDescriptor: string;
  postUri: string;
  event: FeedInteractionEventName;
  /**
   * Accrued visible time in milliseconds, for an `impression`. Server-clamped
   * before it reaches any ranking signal — client telemetry is untrusted.
   */
  durationMs?: number;
}

/** The maximum duration a single foreground video exposure may report. */
export const MAX_VIDEO_PLAYBACK_MS = 60 * 60 * 1000;

/** A foreground video exposure summarized without a post identifier. */
export interface VideoPlaybackInteractionInput {
  event: 'video_playback';
  surface: 'clips' | 'watch';
  feedDescriptor: 'videos' | 'following';
  /**
   * The id of the post whose video played. With it the view counts toward the
   * video's retention (how much of it viewers watch, how many finish it), an
   * anonymous per-video aggregate the Videos feed ranks by; without it the
   * summary only feeds the playback metrics.
   */
  postUri?: string;
  /** Played media progress during the first pass, without jumps or repeats. */
  playedMs: number;
  /** Actively watched wall-clock time that produced the first-pass progress. */
  activeMs: number;
  mediaDurationMs?: number;
  /** The viewer swiped to another clip after playback was ready. */
  swipedAway: boolean;
}

export type FeedInteractionInput = RankedFeedInteractionInput | VideoPlaybackInteractionInput;

/**
 * The request body of `POST /feed/mtn/interactions`. Always a batch, even for a
 * single event: a feed reports N rows at once (a screenful crossing the dwell
 * gate together, or a teardown flush), and one request per row walks straight
 * into the per-IP feed rate limiter.
 */
export interface FeedInteractionBatchInput {
  interactions: FeedInteractionInput[];
}

/**
 * Post id → the post's NEW `viewsCount`, as the server holds it after the write.
 *
 * Only ever carries posts whose count the request actually moved. That is the
 * whole point: the client cannot derive this number. Whether an impression
 * counts is decided entirely server-side (a 24h per-viewer dedupe window, the
 * self-view guard, and the public+published eligibility filter), so a client
 * that optimistically incremented would be wrong in exactly the cases the
 * server declined — and a wrong count never self-corrects, while a late one
 * does.
 */
export type FeedPostViewCounts = Record<string, number>;

/**
 * The response body of `POST /feed/mtn/interactions`.
 *
 * `viewCounts` is ADDITIVE: `success` keeps its previous meaning, so a client
 * that ignores the new field behaves exactly as it did before. It is absent
 * (rather than `{}`) when nothing was counted, which is the common case — a
 * batch is mostly re-reported impressions inside the dedupe window.
 */
export interface FeedInteractionBatchResponse {
  success: boolean;
  viewCounts?: FeedPostViewCounts;
}

/**
 * Hard cap on interactions per request. Bounds the server's per-request fan-out
 * (each entry can trigger a post lookup plus dedupe/dwell writes) and bounds the
 * client's queue drain, so a backlog is spread across requests instead of
 * arriving as one unbounded body.
 */
export const FEED_INTERACTION_BATCH_LIMIT = 50;

export interface SlicedFeedResponse {
  slices: FeedPostSlice[];
  /**
   * The flat post list. NOT a legacy mirror of `slices` — it is LOAD-BEARING and
   * is the SOLE representation for every feed that returns no slices at all:
   * saved posts, the author-likes feed, and the anonymous For You / Videos /
   * Media fallbacks (`FeedEngine.finalizeOrdered` / `runPopularFallback` emit
   * `slices: []`). The client's flat-items branch in `buildFeedRows` is their
   * live render path. Sliced feeds populate BOTH, so any tuner that mutates
   * `slices` must re-flatten into `items` (`FeedResponseBuilder`).
   */
  items: HydratedPost[];
  hasMore: boolean;
  nextCursor?: string;
  totalCount: number;
  /**
   * Set to `true` when the feed is still being populated asynchronously
   * (e.g. a federated user's ActivityPub outbox is syncing in the background).
   * Clients should show a brief loading state and refetch shortly after.
   */
  pending?: boolean;
  /**
   * Recommendation-card placements for THIS page. Only ever present for
   * authenticated viewers on the descriptors in
   * `MtnConfig.feed.interstitials.allowedDescriptors`.
   */
  interstitials?: FeedInterstitialSlot[];
}

/** Which engagement list of a post: who liked it, or who reposted it. */
export type PostEngagementListKind = 'likes' | 'reposts';

/**
 * One person an imported post's own network lists as having liked or reposted it
 * (`GET /posts/:id/likes/origin`, `.../reposts/origin`). Somebody who appears
 * here need not have an Oxy account: none is created until a reader opens them.
 */
export interface PostOriginPerson {
  /** Their id on their network (a DID, an actor URI or `user@domain`): the list key. */
  key: string;
  /** `user@domain`, as the account is named here. */
  handle: string;
  /** What `GET /federation/resolve` and `POST /federation/follow` take for them. */
  resolve: string;
  displayName?: string;
  /** A ready-to-render URL. */
  avatar?: string;
  /** Present when Oxy already holds the account: drawn and opened like any other. */
  user?: PostUser;
}

export interface PostOriginPeopleResponse {
  /**
   * `ok`: `people` is what the origin listed on this page.
   * `not-exposed`: the network or server does not publish this list, so the one
   * shown here is incomplete. `unavailable`: it could not be read just now.
   * `none`: there is nothing to add.
   */
  status: 'ok' | 'not-exposed' | 'unavailable' | 'none';
  people: PostOriginPerson[];
  /** Pass back as `cursor` for the next page. */
  nextCursor?: string;
  /** The origin lists more people than are read here. */
  truncated?: boolean;
  /** Somebody the origin listed on this page is not shown to this reader. */
  partial?: boolean;
}
