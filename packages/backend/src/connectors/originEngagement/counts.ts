/**
 * The totals a payload carries about a post, one parser per shape. Pure.
 *
 * A number a payload does not publish is ABSENT, never zero: the writer keeps
 * what it already knows for an absent total.
 */

/** What an origin reports about one post. */
export interface OriginCounts {
  likes?: number;
  reposts?: number;
  replies?: number;
  quotes?: number;
}

export const ORIGIN_COUNT_KEYS = ['likes', 'reposts', 'replies', 'quotes'] as const;

/** The largest number an `integer` column holds; anything above is junk. */
const MAX_COUNT = 2_147_483_647;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT
    ? value
    : undefined;
}

/** The defined numbers only. */
function counts(values: Record<keyof OriginCounts, unknown>): OriginCounts {
  const result: OriginCounts = {};
  for (const key of ORIGIN_COUNT_KEYS) {
    const value = count(values[key]);
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/** A Bluesky `PostView` (also the quoted post's `#viewRecord`). */
export function blueskyViewCounts(view: unknown): OriginCounts {
  const post = record(view);
  return counts({
    likes: post?.likeCount,
    reposts: post?.repostCount,
    replies: post?.replyCount,
    quotes: post?.quoteCount,
  });
}

/**
 * The totals an ActivityPub object carries about itself. Mastodon puts
 * `likes.totalItems` and `shares.totalItems` on a status and no reply total;
 * Pleroma and Akkoma name their own fields.
 */
export function activityPubCounts(object: unknown): OriginCounts {
  const note = record(object);
  const total = (collection: unknown) => record(collection)?.totalItems;
  return counts({
    likes: total(note?.likes) ?? note?.like_count,
    reposts: total(note?.shares) ?? note?.announcement_count,
    replies: total(note?.replies) ?? note?.repliesCount,
    quotes: undefined,
  });
}

/** A tweet as FxTwitter reports it: the timeline says `reposts`, the status endpoint `retweets`. */
export function fxTweetCounts(tweet: unknown): OriginCounts {
  const status = record(tweet);
  return counts({
    likes: status?.likes,
    reposts: status?.reposts ?? status?.retweets,
    replies: status?.replies,
    quotes: status?.quotes,
  });
}

/** A status of Mastodon's public REST API. */
export function mastodonStatusCounts(status: unknown): OriginCounts {
  const post = record(status);
  return counts({
    likes: post?.favourites_count,
    reposts: post?.reblogs_count,
    replies: post?.replies_count,
    quotes: post?.quotes_count,
  });
}

/** Whether any total is above zero: what makes a post worth a first row. */
export function hasOriginTotal(totals: OriginCounts): boolean {
  return ORIGIN_COUNT_KEYS.some((key) => (totals[key] ?? 0) > 0);
}
