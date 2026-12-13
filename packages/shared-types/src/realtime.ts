/**
 * The PUBLIC realtime namespace — the one Socket.IO namespace on this server
 * that carries no authentication middleware.
 *
 * ## Why it exists
 *
 * Trending is a public surface: a signed-out visitor sees the widget and
 * `/explore/trending`. Every other namespace on this server (`/`,
 * `/notifications`, `/posts`) is behind `oxy.authSocket()`, so an anonymous
 * client cannot connect to any of them and had no way to receive a push at all
 * — it fell back to a slow safety-net poll. This namespace closes that gap
 * WITHOUT weakening any existing one.
 *
 * ## ADMISSION RULE — read before adding an event here
 *
 * An event may be emitted on this namespace only if it is **public by
 * definition**: the exact same bytes would be served to an anonymous HTTP
 * request. Concretely, an event qualifies only when ALL of these hold.
 *
 * 1. It is a **broadcast to everyone**, or to the room of ONE public post
 *    ({@link publicPostRoom}). That room is the only one here: its key comes from
 *    client input, so the server joins it only after the post's own read gate
 *    answers yes for an anonymous reader (a PUBLIC, published post), and the
 *    joins are bounded per socket and per address. Nothing scoped to a person —
 *    a user id, a follow, a private or followers-only post — is ever a room here.
 * 2. It carries **no viewer-scoped data**. Not a user id, not a count that
 *    differs per viewer, not anything gated by follow/block/visibility.
 * 3. It is a **notice, not a payload**: enough to say "refetch", nothing more.
 *    The client re-reads through the normal cached public endpoint, which is
 *    what applies the viewer's filters and the server's coverage rules.
 *
 * Anything failing any one of those belongs on an authenticated namespace.
 * There is no "mostly public" case: this namespace has no identity to check
 * against, so a mistake here is a disclosure to the open internet.
 */
export const PUBLIC_REALTIME_NAMESPACE = '/public';

/**
 * Server → client events on {@link PUBLIC_REALTIME_NAMESPACE}.
 *
 * Every member must satisfy the admission rule documented above: trends and
 * FairCoin's market.
 */
export const PUBLIC_REALTIME_EVENTS = {
  /**
   * A trending batch was recalculated and published.
   *
   * A NOTICE, deliberately: the ~40 bytes here say only "there is a new batch".
   * Inlining the trend list would create a second serialization authority that
   * ignores the reader's `limit`/`type` filters and the series coverage floor,
   * would ship bytes to the many clients that render no trend at all, and would
   * bypass the Redis cache the batch job warms on purpose. The client refetches
   * `GET /trending` — the one cached, filtered path.
   */
  TRENDS_UPDATED: 'trends:updated',
  /**
   * FairCoin's market changed (`GET /faircoin/market`, the same for everyone).
   *
   * A NOTICE, like trends': the market's time and nothing else. A client that shows
   * the market (the `$FAIR` page, the rail's price widget) listens only while it is
   * shown and reads `GET /faircoin/market?at=<updatedAt>` again: the time makes it a
   * new address at the edge, so the edge's minute never hands back the older
   * market, and every reader of that time shares one origin read.
   */
  FAIRCOIN_UPDATED: 'faircoin:updated',
} as const;

/**
 * A PUBLIC post's room on {@link PUBLIC_REALTIME_NAMESPACE}, for readers with no session:
 * joined with `joinPost <id>` and left with `leavePost <id>`, as the signed-in rooms are.
 * It hears only {@link PUBLIC_POST_ROOM_EVENTS}.
 */
export const publicPostRoom = (postId: string): string => `public-post:${postId}`;

/**
 * Server → a public post's room. `post:replied` (a {@link PublicPostRepliedPayload}): the
 * post's replies changed, with the reply count anybody reading the post is shown. A
 * notice: the reader reads `GET /feed/replies/:id` again.
 */
export const PUBLIC_POST_ROOM_EVENTS = {
  REPLIED: 'post:replied',
} as const;

/** Payload of {@link PUBLIC_POST_ROOM_EVENTS.REPLIED}: never who replied. */
export interface PublicPostRepliedPayload {
  postId: string;
  /** Absent when the author hides the count. */
  repliesCount?: number;
  /** The replies its origin lists were just copied here (`PostEngagementCountsPayload.originReplies`). */
  originReplies?: boolean;
  timestamp: string;
}

/** Payload of {@link PUBLIC_REALTIME_EVENTS.FAIRCOIN_UPDATED}. */
export interface FaircoinUpdatedPayload {
  /** The market's `updatedAt` (ISO 8601). */
  updatedAt: string;
}

/** Payload of {@link PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED}. */
export interface TrendsUpdatedPayload {
  /** ISO timestamp of the batch that was just published. */
  calculatedAt?: string;
}

/**
 * The room a client joins to watch ONE post's engagement counters.
 *
 * Derived from a post id the server has already checked this viewer may read —
 * see the `joinPost` handler in `packages/backend/server.ts`. The id travels
 * from the client, so the check is what makes the room safe; the key format
 * alone guarantees nothing.
 */
export const POST_ENGAGEMENT_ROOM_PREFIX = 'post:';

export const postEngagementRoom = (postId: string): string =>
  `${POST_ENGAGEMENT_ROOM_PREFIX}${postId}`;

/**
 * Server → client engagement events, emitted into {@link postEngagementRoom}.
 *
 * The name says which way the counter moved, so a client that renders nothing
 * but numbers can still ignore the ones it does not care about. The numbers
 * themselves are always authoritative — see {@link PostEngagementCountsPayload}.
 */
export const POST_ENGAGEMENT_EVENTS = {
  LIKED: 'post:liked',
  UNLIKED: 'post:unliked',
  REPOSTED: 'post:reposted',
  UNREPOSTED: 'post:unreposted',
  // Emitted alongside the two above for clients shipped before the rename.
  BOOSTED: 'post:boosted',
  UNBOOSTED: 'post:unboosted',
  SAVED: 'post:saved',
  UNSAVED: 'post:unsaved',
  REPLIED: 'post:replied',
} as const;

export type PostEngagementEvent =
  (typeof POST_ENGAGEMENT_EVENTS)[keyof typeof POST_ENGAGEMENT_EVENTS];

/**
 * Server → the author's own `user:<id>` room on `/notifications`: one of their story stickers
 * changed (a vote, a slide, an answer). The payload is `StoryStickerEvent` (`story.ts`).
 */
export const STORY_STICKER_EVENT = 'story:sticker';

/**
 * One post's counters after a write that changed them.
 *
 * ## Every number is the value the database holds, never a delta
 *
 * The emitter reads its counters back from the same `{ new: true }` update that
 * wrote them, so a client applies the number as-is. That is what makes the
 * events order-insensitive: two events that cross on the wire converge on
 * whichever the client saw last, and a client that misses one entirely is
 * corrected by the next. A delta would have to be applied exactly once, in
 * order, which no broadcast can promise.
 *
 * ## An ABSENT counter is not zero — it is "do not touch"
 *
 * Each counter is separately hidden by its author (`UserSettings.privacy.hide*Counts`),
 * and the hydrated DTO already sends `null` for a hidden one. Broadcasting the
 * real number to a room would put back exactly what the author asked to remove,
 * so a hidden counter is OMITTED here and the client leaves its rendered value
 * alone. `undefined` and `0` therefore mean different things; do not coalesce
 * them.
 *
 * ## `actorId` is present only when the action itself is public
 *
 * It is what lets a client discard the echo of its own action (which it already
 * applied optimistically) without depending on a timing window. Saves are
 * viewer-private, so save events carry the count and no actor — which is also
 * why no client can learn WHO saved a post from this room.
 */
export interface PostEngagementCountsPayload {
  postId: string;
  likesCount?: number;
  downvotesCount?: number;
  repostsCount?: number;
  /** Deprecated duplicate of `repostsCount` for clients shipped before the rename. */
  boostsCount?: number;
  repliesCount?: number;
  savesCount?: number;
  /** Oxy user id of whoever acted; omitted for actions that are not public. */
  actorId?: string;
  /**
   * On `post:replied`: the replies the post's origin lists were just copied here (an imported
   * post, `connectors/remoteRepliesImport.ts`). A thread on screen reads its replies again, so
   * the new ones land in their place in its order.
   */
  originReplies?: boolean;
  /** ISO timestamp of the write. */
  timestamp: string;
}

/**
 * Feed types the live `joinFeed`/`leaveFeed` socket contract accepts as a room
 * key. Deliberately narrower than `FeedType` (see `feed.ts`): several of its
 * values (`hashtag`, `topic`, `quotes`, `trending`, ...) describe a feed's
 * QUERY shape, not a room a socket subscribes to, and letting any of them
 * through as a room key is how a client could mint an arbitrary room name —
 * see {@link FEED_ROOM_PREFIX}.
 */
export const SOCKET_FEED_TYPES = [
  'posts',
  'media',
  'replies',
  'likes',
  'boosts',
  'mixed',
  'for_you',
  'following',
  'saved',
  'explore',
  'custom',
] as const;

export type SocketFeedType = (typeof SOCKET_FEED_TYPES)[number];

/**
 * The room prefix `joinFeed`/`leaveFeed` join under. `feedRoom` is scoped to
 * the {@link SOCKET_FEED_TYPES} allow-list; {@link feedUserRoom} is the
 * separate, reserved per-viewer room. Keeping them as distinct functions
 * (rather than one that accepts any string) is what makes
 * `feedRoom('user:<victim>')` impossible to construct — `'user:<victim>'` is
 * not a `SocketFeedType`, so it cannot type-check as an argument here.
 */
export const FEED_ROOM_PREFIX = 'feed:';

export const feedRoom = (feedType: SocketFeedType): string => `${FEED_ROOM_PREFIX}${feedType}`;

/** The room a client joins to watch one user's presence (`subscribePresence`/`unsubscribePresence`). */
export const PRESENCE_ROOM_PREFIX = 'presence:';

export const presenceRoom = (userId: string): string => `${PRESENCE_ROOM_PREFIX}${userId}`;

/**
 * Shape a user id must have to be trusted as a Socket.IO room key or a
 * `DistributedPresenceService` Redis key component. Applied before a socket
 * joins {@link presenceRoom}, not just before the Redis write — Socket.IO
 * accepts any string as a room name, so validating only the Redis side left
 * the join itself unbounded.
 */
export const PRESENCE_USER_ID_PATTERN = /^[a-zA-Z0-9_.:@-]{1,160}$/;

export function isValidPresenceUserId(userId: unknown): userId is string {
  return typeof userId === 'string' && PRESENCE_USER_ID_PATTERN.test(userId);
}
