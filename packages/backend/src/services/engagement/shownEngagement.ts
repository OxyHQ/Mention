/**
 * THE ONE composition of the engagement counts a reader is shown: post DTOs, the
 * vote response and the live post room all go through here, so they cannot
 * disagree. The formula is `displayedEngagement`; this decides whether it applies
 * (`FEDERATION_ORIGIN_TOTALS_DISPLAY`, off by default) and reads the rows.
 *
 * The answer is the same for every reader, and a reader's own like or unlike
 * moves it by exactly one: a vote made here moves Mention's counter and
 * `local_likes` together, and one mirrored from the origin that is withdrawn here
 * moves the counter and `included_likes`
 * (`db/posts/originEngagementRepository.ts`).
 *
 * Compose FIRST, hide AFTER (`engagementCountPrivacy`). Nothing that orders or
 * filters posts reads these numbers: ranking, floors, search filters, popular
 * ordering and insights keep reading `posts.stats_*`, which are never written
 * from them.
 *
 * Fail-soft: a read that fails shows the stored counters.
 */

import { config } from '../../config';
import { readOriginRows } from '../../db/posts/originEngagementRepository';
import { logger } from '../../utils/logger';
import { displayedEngagement, type OriginEngagement } from './displayedEngagement';

/** Mention's counters about to be shown; an absent one stays absent. */
export interface CountsToShow {
  likes?: number;
  reposts?: number;
  /** The reposts among `reposts` that arrived from another network. Never shown. */
  federatedReposts?: number;
  replies?: number;
  quotes?: number;
}

export function originDisplayEnabled(): boolean {
  return config.federation.originTotalsDisplay === 'on';
}

const NONE: ReadonlyMap<string, OriginEngagement> = new Map();

/**
 * The origin rows of these posts, in one primary-key read; none, and no read,
 * while the display is off.
 */
export async function loadShownOrigins(
  postIds: readonly string[],
): Promise<ReadonlyMap<string, OriginEngagement>> {
  if (!originDisplayEnabled() || postIds.length === 0) return NONE;
  try {
    return await readOriginRows(postIds);
  } catch (error) {
    logger.warn('[ShownEngagement] could not read origin totals', {
      error: error instanceof Error ? error.message : String(error),
    });
    return NONE;
  }
}

/**
 * `stored`, with each count it carries replaced by the one to show. Reposts need
 * `federatedReposts` beside them, or they stay as stored: without it the reposts
 * made here cannot be told apart.
 */
export function composeShownCounts<T extends CountsToShow>(
  stored: T,
  origin: OriginEngagement | undefined,
): T {
  if (!origin) return stored;
  const shown = displayedEngagement(
    {
      likes: stored.likes ?? 0,
      reposts: stored.reposts ?? 0,
      federatedReposts: stored.federatedReposts ?? 0,
      replies: stored.replies ?? 0,
      quotes: stored.quotes ?? 0,
    },
    origin,
  );
  const composed: CountsToShow = {};
  if (stored.likes !== undefined) composed.likes = shown.likes;
  if (stored.reposts !== undefined && stored.federatedReposts !== undefined) {
    composed.reposts = shown.reposts;
  }
  if (stored.replies !== undefined) composed.replies = shown.replies;
  if (stored.quotes !== undefined) composed.quotes = shown.quotes;
  return { ...stored, ...composed };
}
