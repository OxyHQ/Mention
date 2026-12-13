/**
 * MTN Feed Descriptor Type System
 *
 * Type-safe, parseable identifiers for feed sources.
 * Replaces the loose FeedType string union.
 */

/**
 * The tabs a profile feed can be sliced by. Each maps 1:1 to a tab on the
 * profile screen, so every one of them must resolve to an author feed —
 * `author|<oxyUserId>|<filter>`.
 */
export type AuthorFeedFilter =
  | 'posts'
  | 'replies'
  | 'media'
  | 'videos'
  | 'likes'
  | 'reposts'
  /** Deprecated alias of `reposts`, kept for clients shipped before the rename. */
  | 'boosts'
  | 'mentions';

/** {@link AuthorFeedFilter} as a runtime list, in profile-tab order. */
export const AUTHOR_FEED_FILTERS: readonly AuthorFeedFilter[] = [
  'posts',
  'replies',
  'media',
  'videos',
  'likes',
  'reposts',
  'boosts',
  'mentions',
];

/** Narrow an arbitrary string to an {@link AuthorFeedFilter}. */
export function isAuthorFeedFilter(value: string | undefined): value is AuthorFeedFilter {
  return value !== undefined && (AUTHOR_FEED_FILTERS as readonly string[]).includes(value);
}

export type FeedDescriptor =
  | 'following'
  | 'following_direct'
  /** Subscriptions: the Following timeline's videos only, newest first. */
  | 'following_videos'
  | 'for_you'
  | 'explore'
  | 'videos'
  | 'media'
  /**
   * Photos: trending photo posts plus, for a signed-in reader, their follows'
   * photos. A photo is an image (never a video or its poster); the TV
   * screensaver reads it.
   */
  | 'photos'
  | 'saved'
  /** Saved videos: the viewer's bookmarks that carry a video (a TV's Saved). */
  | 'saved_videos'
  | 'trending'
  | 'mutuals'
  | 'friends_popular'
  | 'friends_of_friends'
  | `author|${string}`
  | `author|${string}|${AuthorFeedFilter}`
  | `custom|${string}`
  | `hashtag|${string}`
  | `topic|${string}`
  | `trend|${string}`
  | `list|${string}`
  /** A topic context stat's source-accounts feed: `topicstat|<topicId>|<statId>`. */
  | `topicstat|${string}|${string}`
  /**
   * ONE lane's tab. A single parameter — the lane id — because a lane already
   * knows its own publisher (see {@link AuthorFeedFilter} for why a lane is NOT
   * an author-feed filter: those are static profile tabs, a lane is dynamic).
   */
  | `lane|${string}`
  | `feedgen|${string}`;

export type FeedDescriptorSource =
  | 'following'
  | 'following_direct'
  | 'following_videos'
  | 'for_you'
  | 'explore'
  | 'videos'
  | 'media'
  | 'photos'
  | 'saved'
  | 'saved_videos'
  | 'trending'
  | 'mutuals'
  | 'friends_popular'
  | 'friends_of_friends'
  | 'author'
  | 'custom'
  | 'hashtag'
  | 'topic'
  | 'trend'
  | 'list'
  | 'topicstat'
  | 'lane'
  | 'feedgen';

/**
 * The feeds that put posts in front of a reader who did not choose them. The
 * server screens exactly these, and the app offers "show less like this" on them.
 */
export const RECOMMENDATION_FEED_SOURCES = [
  'for_you',
  'explore',
  'videos',
  'media',
  'photos',
  'trending',
  'friends_popular',
] as const satisfies readonly FeedDescriptorSource[];

export type RecommendationFeedSource = (typeof RECOMMENDATION_FEED_SOURCES)[number];

export function isRecommendationFeedSource(value: string): value is RecommendationFeedSource {
  return (RECOMMENDATION_FEED_SOURCES as readonly string[]).includes(value);
}

export interface ParsedFeedDescriptor {
  source: FeedDescriptorSource;
  params: string[];
}

/**
 * Parse a feed descriptor string into its source and parameters.
 */
export function parseFeedDescriptor(descriptor: FeedDescriptor): ParsedFeedDescriptor {
  const parts = descriptor.split('|');
  const source = parts[0] as FeedDescriptorSource;
  const params = parts.slice(1);
  return { source, params };
}

/**
 * Build a feed descriptor from source and params.
 */
export function buildFeedDescriptor(
  source: FeedDescriptorSource,
  ...params: string[]
): FeedDescriptor {
  const descriptor = params.length === 0 ? source : `${source}|${params.join('|')}`;
  if (!isValidFeedDescriptor(descriptor)) {
    throw new Error(`Invalid feed descriptor: ${descriptor}`);
  }
  return descriptor;
}

/**
 * Check whether a string is a valid feed descriptor.
 */
export function isValidFeedDescriptor(value: string): value is FeedDescriptor {
  const simpleSources: ReadonlySet<FeedDescriptorSource> = new Set([
    'following',
    'following_direct',
    'following_videos',
    'for_you',
    'explore',
    'videos',
    'media',
    'photos',
    'saved',
    'saved_videos',
    'trending',
    'mutuals',
    'friends_popular',
    'friends_of_friends',
  ]);
  const [source, ...params] = value.split('|');

  if (simpleSources.has(source as FeedDescriptorSource)) {
    return params.length === 0;
  }
  if (source === 'author') {
    return (
      (params.length === 1 || params.length === 2) &&
      isNonEmptyParam(params[0]) &&
      (params.length === 1 || isAuthorFeedFilter(params[1]))
    );
  }
  // `trend` takes a term that may legitimately contain spaces (`trend|todd
  // blanche`), which the `|`-delimited split leaves in one param untouched. An
  // optional second param orders it: `trend|<term>|top` ranks the same posts.
  if (source === 'trend') {
    return (
      isNonEmptyParam(params[0]) &&
      (params.length === 1 || (params.length === 2 && isTrendSort(params[1])))
    );
  }
  if (source === 'topicstat') {
    return params.length === 2 && isNonEmptyParam(params[0]) && isNonEmptyParam(params[1]);
  }
  if (['custom', 'hashtag', 'topic', 'list', 'lane', 'feedgen'].includes(source)) {
    return params.length === 1 && isNonEmptyParam(params[0]);
  }
  return false;
}

/**
 * How a channel's videos tab (`author|<id>|videos`) is ordered, passed as `&sort=`: newest first
 * (`recent`, the default), most viewed first (`popular`), or oldest first (`oldest`).
 */
export const AUTHOR_VIDEO_SORTS = ['recent', 'popular', 'oldest'] as const;
export type AuthorVideoSort = (typeof AUTHOR_VIDEO_SORTS)[number];

export function isAuthorVideoSort(value: string | undefined): value is AuthorVideoSort {
  return value !== undefined && (AUTHOR_VIDEO_SORTS as readonly string[]).includes(value);
}

/** Orders a trend's posts: newest first (`latest`) or ranked by engagement (`top`). */
export function isTrendSort(value: string | undefined): value is 'latest' | 'top' {
  return value === 'latest' || value === 'top';
}

function isNonEmptyParam(value: string | undefined): value is string {
  return value !== undefined && value.trim().length > 0;
}
