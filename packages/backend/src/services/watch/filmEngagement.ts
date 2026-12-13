/**
 * A catalog film's counts: its post's likes, reposts, replies, saves and quotes, as the post API
 * draws them for any post (docs/film-catalog.md).
 *
 * Read by hydrating the film's post, the one path every post card's counts come from, so a film's
 * page and its post can never disagree: the owner's hidden counts are `null`, a reader who may not
 * read the post (a draft, a country or age the film does not allow) gets none.
 */

import type { PostEngagementSummary } from '@mention/shared-types';
import type { PostRecord } from '../../db/posts/postRecord';
import { logger } from '../../utils/logger';
import { type HydrationOptions, postHydrationService } from '../posts/PostHydrationService';

/** The film post's counts for this reader, or `undefined` when they could not be read. */
export async function filmEngagement(
  post: PostRecord,
  options: HydrationOptions,
): Promise<PostEngagementSummary | undefined> {
  try {
    const [hydrated] = await postHydrationService.hydratePosts([post], {
      ...options,
      maxDepth: 0,
      includeLinkMetadata: false,
      includeQuoteCounts: true,
      includeCommunityNotes: false,
    });
    return hydrated?.engagement;
  } catch (error) {
    logger.warn('[filmCatalog] film counts failed', { postId: post.id, error });
    return undefined;
  }
}
