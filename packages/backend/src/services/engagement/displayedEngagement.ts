/**
 * THE ONE definition of the engagement count a reader is shown for a post, from
 * what Mention holds (`posts.stats_*`) and what the post's own network reports
 * (`post_origin_engagement`):
 *
 *     max(stored, origin - included + local)
 *
 *  - `stored`: Mention's counter, every vote or repost it holds, mirrored ones
 *    included;
 *  - `origin`: the network's total; unknown (NULL, or no row) shows `stored`;
 *  - `included`: how many of the ones made on Mention that total already counts;
 *  - `local`: how many made on Mention there are now.
 *
 * So `origin - included` is everybody else's, `local` is added back exactly once,
 * and the answer never falls below what Mention itself can list. A mirrored vote
 * is inside both `stored` and `origin`, which the `max` does not add up.
 *
 * `shownEngagement.ts` is what applies it, behind a switch. Ranking, floors,
 * search filters and insights keep reading the stored counters.
 */

/** Mention's own counters of one post. */
export interface StoredEngagement {
  /** `stats_likes_count`. */
  likes: number;
  /** `stats_reposts_count`. */
  reposts: number;
  /** `stats_federated_reposts_count`: the reposts that arrived from another network. */
  federatedReposts: number;
  /** `stats_comments_count`. */
  replies: number;
  /** Quotes have no stored counter: the count of quote rows, where a surface has it. */
  quotes: number;
}

/** The columns of a `post_origin_engagement` row the display reads. */
export interface OriginEngagement {
  likes: number | null;
  reposts: number | null;
  replies: number | null;
  quotes: number | null;
  includedLikes: number;
  includedReposts: number;
  localLikes: number;
}

export interface DisplayedEngagement {
  likes: number;
  reposts: number;
  replies: number;
  quotes: number;
}

/** `max(stored, origin - included + local)`, or `stored` while the origin's total is unknown. */
export function displayedCount(
  stored: number,
  origin: number | null | undefined,
  included = 0,
  local = 0,
): number {
  if (origin === null || origin === undefined) return stored;
  return Math.max(stored, origin - included + local);
}

/**
 * {@link displayedCount} for each count of one post. Replies and quotes have no
 * `included` or `local` figure, so they show the larger of the two totals.
 */
export function displayedEngagement(
  stored: StoredEngagement,
  origin: OriginEngagement | null | undefined,
): DisplayedEngagement {
  return {
    likes: displayedCount(stored.likes, origin?.likes, origin?.includedLikes, origin?.localLikes),
    reposts: displayedCount(
      stored.reposts,
      origin?.reposts,
      origin?.includedReposts,
      Math.max(0, stored.reposts - stored.federatedReposts),
    ),
    replies: displayedCount(stored.replies, origin?.replies),
    quotes: displayedCount(stored.quotes, origin?.quotes),
  };
}
